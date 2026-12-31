//! nova_sim: run a scene bundle with recorded inputs and write a trace.
//!   nova_sim run <bundle.json> <inputs.json> <trace.jsonl> [--digest <digest.jsonl>] [--digest-every N]
//!     [--states <file>]      (a hash of the whole state after every tick, a line each: to compare two builds)
//!     [--dropped <file>]     (the inputs that were dropped, a line of JSON each: sim::systems::player::input::Dropped)
//!     [--inputs-told <file>] (every input of the records: what became of it (`Seen`), the digest and its pilot's keys right after it)
//!     [--perturb-digest T]   (TEST ONLY: nudge one untraced value after tick T)
//!   nova_sim refusals <bundle.json> <inputs.json>   (the run is the one without the inputs it drops)
//!   nova_sim rollback <bundle.json> <inputs.json> [tick]   (at the middle, or at that tick: snapshot/restore/rerun check, trace + digest)
//!   nova_sim two-worlds <a.json> <b.json> <inputs.json> [ticks]   (each world as in a thread of its own:
//!     after the other, and in turns with it; ts_harness/two_bundles.mjs)
//!   nova_sim apart <bundle.json> <inputs.json> [<bundle.json> <inputs.json> ...]   (each room loaded in two texts, all
//!     on the tables of the first, against its whole bundle; ts_harness/apart.mjs)
//!   nova_sim digest-components                      (JSON list of the components sim::digest encodes)
//!   nova_sim digest-tokens <bundle.json> <inputs.json> <tick> [--perturb-digest T]
//!     (digest token dump after <tick>)
//!   nova_sim digestbench <bundle.json> <inputs.json> <tick> [entities] [iters]   (digest cost)
//!   nova_sim collision <cases.json> <out.txt>       (ts_harness/collision_diff.mjs)
//!   nova_sim parse <Nova_Data root> <out.json> [--no-plugins] [--no-sprite-sheets] [--verbose]
//!     [--bench N] [--hull-bench N]   (Rust novaparse: every sim record type; see parser.rs)
//!   nova_sim hulls-check <bundle.json> <Nova_Data root> [--hulls-no-plugins]
//!     (the bundle's hull templates vs the ones scene_hulls derives from the data files)
//!
//! Every command that loads a bundle also takes `--hulls-root <Nova_Data root>`
//! [`--hulls-no-plugins`]: the bundle then has no `hulls.spriteSheets` and the
//! hull templates are derived from the data files (crate scene_hulls).
//!   nova_sim memprobe <bundle.json> <inputs.json> [ring]   (snapshot ring memory)
//!   nova_sim lists <bundle.json> <inputs.json>   (every list in the pools has one owner, after each tick's
//!     inputs and each step; the same room with shuffled pools; how long lists get and how often they cross)
//!   nova_sim days <bundle.json> <inputs.json> <laps>   (the inputs over and over: no list leaks, the pools stop growing)
//!   nova_sim stepcost <bundle.json> <inputs.json> raw|safe [passes]   (a rollback loop, to
//!     count instructions of: sim::step_raw or sim::try_step)
//!   nova_sim profile <bundle.json> <inputs.json> [reps]    (per-system time; --features systime)
//!   nova_sim snapbench <bundle.json> <inputs.json> <tick> <entities> [iters]
//!     (snapshot+restore timing: run to <tick>, pad the world to <entities> by
//!     duplicating its entities round-robin under fresh ids; never stepped)

mod collision_cmd;
mod parser;

use sim::systems::player::input::Dropped;
use std::fs;
use std::io::Write;

/// `--hulls-root <root>` / `--hulls-no-plugins` (see the header).
static HULLS_ROOT: std::sync::OnceLock<(String, bool)> = std::sync::OnceLock::new();

/// Tick `t` with its inputs; returns those that were dropped. A void one is no result, whatever is asked for.
#[inline]
fn one_tick(w: &mut sim::world::World, data: &sim::data::Data, log: &sim::inputs::InputLog, t: usize) -> Result<Vec<Dropped>, String> {
    one_tick_seen(w, data, log, t, |_, _| {})
}

fn one_tick_seen(w: &mut sim::world::World, data: &sim::data::Data, log: &sim::inputs::InputLog, t: usize,
    seen: impl FnMut(&sim::world::World, sim::systems::player::input::Seen)) -> Result<Vec<Dropped>, String> {
    let dropped = log.apply_seen(w, data, t, seen)?;
    sim::step_raw(w, data);
    match w.fault.take() {
        None => Ok(dropped),
        Some(what) => Err(format!("a tick was void: {}", what)),
    }
}

/// `wire <bundle> <file>`: of each line, an entity as a record sends it, what the room's decoder makes: {name, components} or null.
fn wire(bundle: &str, file: &str) -> Result<(), String> {
    let s = sim::scene::load_bundle(&fs::read_to_string(bundle).map_err(|e| e.to_string())?)?;
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for l in std::fs::read_to_string(file).map_err(|e| e.to_string())?.lines() {
        let v = serde_json::from_str(l).map_err(|e| e.to_string())?;
        let e = sim::wire::decode(&v, &s.data).map(|e| serde_json::json!({ "name": e.name, "components": e.components }));
        writeln!(out, "{}", serde_json::to_string(&e).unwrap()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    let mut args: Vec<String> = std::env::args().collect();
    let plugins = !args.iter().any(|a| a == "--hulls-no-plugins");
    if let Some(i) = args.iter().position(|a| a == "--hulls-root") {
        let root = args.get(i + 1).expect("--hulls-root <root>").clone();
        args.drain(i..i + 2);
        HULLS_ROOT.set((root, plugins)).unwrap();
    }
    args.retain(|a| a != "--hulls-no-plugins");
    let r = match args.get(1).map(|s| s.as_str()) {
        Some("run") => run(&args[2], &args[3], &args[4], &args[5..]),
        Some("digest-components") => {
            println!("{}", serde_json::to_string(sim::digest::components::COMPONENTS).unwrap());
            Ok(())
        }
        Some("digest-tokens") => digest_tokens(&args[2], &args[3], &args[4], &args[5..]),
        Some("digestbench") => digestbench(&args[2], &args[3], &args[4], args.get(5), args.get(6)),
        Some("rollback") => rollback(&args[2], &args[3], args.get(4)),
        Some("refusals") => refusals(&args[2], &args[3]),
        Some("two-worlds") => two_worlds(&args[2], &args[3], &args[4], args.get(5)),
        Some("detmath") => detmath_cmd(&args[2], &args[3]),
        Some("collision") => collision_cmd::run(&args[2], &args[3]),
        Some("parse") => parser::parse_cmd(&args[2..]),
        Some("hulls-check") => hulls_check(&args[2], &args[3], plugins),
        Some("memprobe") => memprobe(&args[2], &args[3], args.get(4)),
        Some("reuse") => reuse(&args[2], &args[3]),
        Some("lists") => lists(&args[2], &args[3]),
        Some("wire") => wire(&args[2], &args[3]),
        Some("apart") => apart(&args[2], &args[3], &args[4..]),
        Some("same-room") => same_room(&args[2], &args[3]),
        Some("derive") => derive(&args[2], &args[3..]),
        Some("days") => days(&args[2], &args[3], &args[4]),
        Some("stepcost") => stepcost(&args[2], &args[3], args[4] == "safe", args.get(5)),
        Some("profile") => profile(&args[2], &args[3], args.get(4)),
        Some("snapbench") => snapbench(&args[2], &args[3], &args[4], &args[5], args.get(6)),
        _ => Err("usage: nova_sim run|rollback ...".to_string()),
    };
    if let Err(e) = r {
        eprintln!("error: {}", e);
        std::process::exit(2);
    }
}

fn load(bundle: &str, inputs: &str) -> Result<(sim::scene::Scene, sim::inputs::InputLog), String> {
    let text = fs::read_to_string(bundle).map_err(|e| e.to_string())?;
    let mut scene = match HULLS_ROOT.get() {
        Some((root, plugins)) => scene_hulls::load_bundle(&text, &novaparse::FsSource, root, *plugins)?,
        None => sim::scene::load_bundle(&text)?,
    };
    sim::check_system_order(&scene.system_order)?;
    let log = sim::inputs::InputLog::from_json(
        &fs::read_to_string(inputs).map_err(|e| e.to_string())?, &mut scene.data)?;
    Ok((scene, log))
}

fn flag_value<'a>(rest: &'a [String], flag: &str) -> Option<&'a str> {
    rest.iter().position(|a| a == flag).and_then(|i| rest.get(i + 1)).map(|s| s.as_str())
}

fn run(bundle: &str, inputs: &str, trace: &str, rest: &[String]) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let mut out = std::io::BufWriter::new(fs::File::create(trace).map_err(|e| e.to_string())?);
    let mut dig = match flag_value(rest, "--digest") {
        Some(p) => Some(std::io::BufWriter::new(fs::File::create(p).map_err(|e| e.to_string())?)),
        None => None,
    };
    let mut states = match flag_value(rest, "--states") {
        Some(p) => Some(std::io::BufWriter::new(fs::File::create(p).map_err(|e| e.to_string())?)),
        None => None,
    };
    let mut told = match flag_value(rest, "--inputs-told") {
        Some(p) => Some(std::io::BufWriter::new(fs::File::create(p).map_err(|e| e.to_string())?)),
        None => None,
    };
    let mut drops = match flag_value(rest, "--dropped") {
        Some(p) => Some(std::io::BufWriter::new(fs::File::create(p).map_err(|e| e.to_string())?)),
        None => None,
    };
    let perturb: Option<u64> = flag_value(rest, "--perturb-digest").map(|t| t.parse().expect("--perturb-digest tick"));
    let last = log.frames.len() as u64;
    let every: u64 = flag_value(rest, "--digest-every").map(|t| t.parse().expect("--digest-every N"))
        .unwrap_or(sim::digest::DIGEST_EVERY);
    let mut digest = |w: &sim::world::World, tick: u64| {
        if let Some(d) = dig.as_mut() {
            if sim::digest::is_checkpoint(tick, last, every) {
                writeln!(d, "{}", sim::digest::digest_line(w, &scene.data, tick)).unwrap();
            }
        }
    };
    writeln!(out, "{}", sim::trace::trace_line(&scene.world, &scene.data, 0)).unwrap();
    digest(&scene.world, 0);
    for t in 0..log.frames.len() {
        let dropped = match told.as_mut() {
            None => one_tick(&mut scene.world, &scene.data, &log, t)?,
            Some(f) => one_tick_seen(&mut scene.world, &scene.data, &log, t, |w, s| {
                let mut row = serde_json::to_value(s).unwrap();
                row["digest"] = format!("{:08x}", sim::digest::digest_between_inputs(w, &scene.data)).into();
                row["keys"] = sim::systems::player::input::keys_of(w, &scene.data, s.peer);
                writeln!(f, "{}", row).unwrap();
            })?,
        };
        if let Some(f) = drops.as_mut() {
            for d in &dropped {
                writeln!(f, "{}", serde_json::to_string(d).unwrap()).unwrap();
            }
        }
        if perturb == Some(t as u64 + 1) {
            eprintln!("TEST PERTURBATION after tick {}: {}", t + 1,
                sim::digest::perturb_for_test(&mut scene.world, &scene.data));
        }
        writeln!(out, "{}", sim::trace::trace_line(&scene.world, &scene.data, t as u64 + 1)).unwrap();
        digest(&scene.world, t as u64 + 1);
        if let Some(s) = states.as_mut() {
            writeln!(s, "{} {:016x}", t + 1, sim::state::hash(&scene.world)).unwrap();
        }
    }
    Ok(())
}

/// The digest token dump (ts_harness/digest.mjs digestTokens format) after
/// `tick` steps.
fn digest_tokens(bundle: &str, inputs: &str, tick: &str, rest: &[String]) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let tick: usize = tick.parse().map_err(|_| "tick")?;
    let perturb: Option<usize> = flag_value(rest, "--perturb-digest").map(|t| t.parse().expect("--perturb-digest tick"));
    for t in 0..tick {
        one_tick(&mut scene.world, &scene.data, &log, t)?;
        if perturb == Some(t + 1) {
            sim::digest::perturb_for_test(&mut scene.world, &scene.data);
        }
    }
    println!("{}", sim::digest::digest_tokens(&scene.world, &scene.data));
    Ok(())
}

/// Cost of one `sim::digest::digest` call: run to `tick`, optionally pad
/// the world to `entities` (as snapbench), then time `iters` calls.
fn digestbench(bundle: &str, inputs: &str, tick: &str, entities: Option<&String>,
               iters: Option<&String>) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let tick: usize = tick.parse().map_err(|_| "tick")?;
    for t in 0..tick {
        one_tick(&mut scene.world, &scene.data, &log, t)?;
    }
    if let Some(n) = entities {
        pad_world(&mut scene.world, n.parse().map_err(|_| "entities")?);
    }
    let iters: usize = iters.map(|s| s.parse().unwrap_or(2000)).unwrap_or(2000);
    let mut acc = 0u32;
    let t0 = std::time::Instant::now();
    for _ in 0..iters {
        acc ^= std::hint::black_box(sim::digest::digest(&scene.world, &scene.data));
    }
    let us = t0.elapsed().as_secs_f64() * 1e6 / iters as f64;
    println!("digest: {} entities (+{} static), {:.2} us/call (xor {:08x})", scene.world.entities.len(),
        scene.data.static_entities.len(), us, acc);
    Ok(())
}

/// Run to the midpoint or to `from`, snapshot, run to the end (A), restore, rerun to the
/// end (B): A and B must be identical at every tick, in trace, digest and
/// everything a snapshot holds (sim::state).
fn rollback(bundle: &str, inputs: &str, from: Option<&String>) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let n = log.frames.len();
    let mid = from.map_or(Ok(n / 2), |t| t.parse::<usize>().map_err(|e| format!("{t}: {e}")))?;
    if mid >= n {
        return Err(format!("no tick to play again from {mid} of {n}"));
    }
    for t in 0..mid {
        one_tick(&mut scene.world, &scene.data, &log, t)?;
    }
    let snap = scene.world.snapshot();
    let mut a = Vec::new();
    let mut da = Vec::new();
    let mut states = Vec::new();
    let mut drops = Vec::new();
    for t in 0..n - mid {
        drops.push(one_tick(&mut scene.world, &scene.data, &log, mid + t)?);
        scene.world.check_lists().map_err(|e| format!("tick {}: {}", mid + t + 1, e))?;
        states.push(sim::state::hash(&scene.world));
        a.push(sim::trace::trace_line(&scene.world, &scene.data, (mid + t + 1) as u64));
        da.push(sim::digest::digest_full(&scene.world, &scene.data));
        // The snapshot codec must reproduce every tick's world exactly.
        sim::snapshot::verify_roundtrip(&scene.world)
            .map_err(|e| format!("tick {}: {}", mid + t + 1, e))?;
    }
    scene.world.restore_from(&snap);
    scene.world.check_lists().map_err(|e| format!("restored to tick {}: {}", mid, e))?;
    for t in 0..n - mid {
        let dropped = one_tick(&mut scene.world, &scene.data, &log, mid + t)?;
        scene.world.check_lists().map_err(|e| format!("tick {}, rerun: {}", mid + t + 1, e))?;
        let unlike: Vec<&str> = [
            ("trace", sim::trace::trace_line(&scene.world, &scene.data, (mid + t + 1) as u64) != a[t]),
            ("digest", sim::digest::digest_full(&scene.world, &scene.data) != da[t]),
            ("state", sim::state::hash(&scene.world) != states[t]),
            ("dropped inputs", dropped != drops[t]),
        ].into_iter().filter(|x| x.1).map(|x| x.0).collect();
        if !unlike.is_empty() {
            let (mut straight, _) = load(bundle, inputs)?;
            for t in 0..=mid + t {
                one_tick(&mut straight.world, &straight.data, &log, t)?;
            }
            let first = sim::state::first_difference(&sim::state::text(&straight.world), &sim::state::text(&scene.world));
            return Err(format!("ROLLBACK MISMATCH at tick {}: unlike the straight run in {}; first field: {}",
                mid + t + 1, unlike.join(", "), first.as_deref().unwrap_or("none")));
        }
    }
    println!("ROLLBACK OK: snapshot at tick {}, {} ticks rerun identical (trace, digest and state, every tick; \
              snapshot roundtrip exact every tick; each list has its one owner)",
        mid, n - mid);
    Ok(())
}

/// The scene again, with everything nobody can name any more freed (sim::unused): in one run every
/// tick, `KEEP` ticks behind, and going back that far every `BACK` ticks; in one as often as
/// that, and the inputs read again each time; in one with the numbers given out of order (reused::scramble).
/// Each tick must be that of the straight run, in trace, digest and dropped inputs, and at the end the
/// tables hold no more than is there (sim::unused::left_over). To read the inputs again adds nothing.
fn reuse(bundle: &str, inputs: &str) -> Result<(), String> {
    const KEEP: usize = 20;
    const BACK: usize = 50;
    let (mut straight, log) = load(bundle, inputs)?;
    let text = fs::read_to_string(inputs).map_err(|e| e.to_string())?;
    let held = straight.data.in_use();
    for _ in 0..2 {
        sim::inputs::InputLog::from_json(&text, &mut straight.data)?;
    }
    if held != straight.data.in_use() {
        return Err(format!("REUSE: the inputs read once more: {:?} instead of {:?}", straight.data.in_use(), held));
    }
    let n = log.frames.len();
    // (A trace line of a full room is long: its hash.)
    let hashed = |line: String| {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut h = DefaultHasher::new();
        line.hash(&mut h);
        h.finish()
    };
    let mut want = Vec::new();
    for t in 0..n {
        let dropped = one_tick(&mut straight.world, &straight.data, &log, t)?;
        want.push((hashed(sim::trace::trace_line(&straight.world, &straight.data, t as u64 + 1)),
            sim::digest::digest_full(&straight.world, &straight.data), dropped));
    }
    let mut freed = [0; 3];
    let mut tables = Vec::new();
    for (run, again) in [false, true, false].into_iter().enumerate() {
        sim::reused::scramble(run == 2);
        let (mut s, mut log) = load(bundle, inputs)?;
        let mut snaps = std::collections::VecDeque::from([s.world.snapshot()]); // (before each tick from `from` on)
        let mut from = 0;
        let mut at = 0;
        let mut furthest = 0;
        while at < n {
            let dropped = one_tick(&mut s.world, &s.data, &log, at)?;
            at += 1;
            let got = (hashed(sim::trace::trace_line(&s.world, &s.data, at as u64)), sim::digest::digest_full(&s.world, &s.data), dropped);
            if got != want[at - 1] {
                return Err(format!("REUSE MISMATCH at tick {} of run {}: unlike the straight run in {}", at, run + 1,
                    if got.0 != want[at - 1].0 { "trace" } else if got.1 != want[at - 1].1 { "digest" } else { "dropped inputs" }));
            }
            snaps.push_back(s.world.snapshot());
            let first = at > furthest;
            furthest = furthest.max(at);
            if first && at % BACK == 0 {
                at = from;
                s.world.restore_from(&snaps[0]);
                snaps.truncate(1);
                continue;
            }
            if first && at - from > KEEP && (!again || at % BACK == 1) {
                while at - from > KEEP {
                    snaps.pop_front();
                    from += 1;
                }
                let mut oldest = s.world.clone();
                oldest.restore_from(&snaps[0]);
                if again {
                    // (New numbers for the same names, or the same.)
                    log = sim::inputs::InputLog::from_json(&text, &mut s.data)?;
                }
                sim::unused::free(&mut s.data, &mut log, from, &oldest, &s.world, &());
            }
        }
        let last = s.world.clone();
        sim::unused::free(&mut s.data, &mut log, n, &last, &s.world, &());
        if sim::digest::digest_full(&s.world, &s.data) != want[n - 1].1 {
            return Err("REUSE MISMATCH: the digest of the end, once all is freed".into());
        }
        // (Not even if no run frees them.)
        let left = sim::unused::left_over(&s.data, &log, &s.world);
        if !left.is_empty() {
            return Err(format!("REUSE: {} rows that nobody has any more are left at the end of run {}: {}", left.len(), run + 1,
                left.iter().take(8).cloned().collect::<Vec<_>>().join("; ")));
        }
        freed[run] = s.data.freed();
        tables.push(s.data.in_use());
    }
    if tables.iter().any(|t| *t != tables[0]) {
        return Err(format!("REUSE: in use at the end of each run: {:?}", tables));
    }
    println!("REUSE OK: {} ticks identical (trace, digest, dropped inputs); {:?} rows freed; in use {:?} of {:?}",
        n, freed, tables[0].map(|t| t.1), straight.data.in_use());
    Ok(())
}

/// The inputs a scene drops in its run (ts_harness/weapon_refusals.mjs, the drop_ scenes): the
/// room must be, before every step and after it, the one that never was sent them, in
/// trace, digest and state (sim::state). Prints a line per dropped input.
fn refusals(bundle: &str, inputs: &str) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let mut dropped = Vec::new();
    for t in 0..log.frames.len() {
        dropped.extend(one_tick(&mut scene.world, &scene.data, &log, t)?);
    }
    for d in &dropped {
        println!("REFUSED {}", serde_json::to_string(d).unwrap());
    }
    let (mut scene, _) = load(bundle, inputs)?;
    let (mut other, _) = load(bundle, inputs)?;
    let without = log.without(&dropped);
    let (mut left, mut kept) = (0, sim::systems::player::turned_away::Kept::of(&scene.world));
    let mut told = scene.world.turned_away.clone();
    for t in 0..log.frames.len() {
        // (But for the ships it was sent and turned away, which a room keeps in mind: `World::turned_away`. Whom, `Kept` says.)
        let same = |a: &mut sim::scene::Scene, b: &mut sim::scene::Scene, when: &str| {
            let away = [&mut *a, &mut *b].map(|s| std::mem::take(&mut s.world.turned_away));
            let state = |s: &sim::scene::Scene| (sim::trace::trace_line(&s.world, &s.data, t as u64),
                // (None of half a tick, where its events wait; the hash has all that the digest has.)
                s.world.events.is_empty().then(|| sim::digest::digest_line(&s.world, &s.data, t as u64)), sim::state::hash(&s.world), s.world.events.len(),
                s.world.control_ticks.clone());
            if state(a) != state(b) {
                return Err(format!("tick {}, {}: not the run without the refused inputs", t + 1, when));
            }
            [a.world.turned_away, b.world.turned_away] = away;
            Ok(())
        };
        let again = log.apply_checked(&mut scene.world, &scene.data, t, &mut kept)?;
        if !again.iter().eq(dropped.iter().filter(|d| d.tick == t as u64)) {
            return Err(format!("tick {}: record by record it drops {:?}", t + 1, again));
        }
        if scene.world.turned_away != told {
            told.clone_from(&scene.world.turned_away);
            let rows: Vec<_> = told.iter().map(|t| [scene.data.player.peers[t.peer].clone(), scene.data.format_uuid(t.ship)]).collect();
            println!("TURNED AWAY {}", serde_json::to_string(&(t, rows)).unwrap());
        }
        left += without.apply(&mut other.world, &other.data, t)?.iter().filter(|d| d.kind != "missionShip").count();
        same(&mut scene, &mut other, "its inputs")?;
        for s in [&mut scene, &mut other] {
            sim::step_raw(&mut s.world, &s.data);
            if let Some(what) = s.world.fault.take() {
                return Err(format!("tick {} is void: {}", t + 1, what));
            }
        }
        same(&mut scene, &mut other, "stepped")?;
    }
    if left > 0 {
        return Err(format!("{} inputs are dropped from the log without those that are", left));
    }
    println!("REFUSALS OK: {} inputs dropped in {} ticks, the run as without them", dropped.len(), log.frames.len());
    Ok(())
}

/// Nothing that outlives a step or a load (the thread-local scratch and caches)
/// may carry from one world into another. Worlds of two bundles are stepped in
/// one thread, one after the other in both orders and in turns; the digest of
/// each after every tick must be that of a run in a fresh thread.
fn two_worlds(a: &str, b: &str, inputs: &str, ticks: Option<&String>) -> Result<(), String> {
    let ticks: usize = ticks.map_or(Ok(usize::MAX), |t| t.parse().map_err(|_| "ticks"))?;
    let run = |bundles: &[&str], in_turns: bool| -> Result<Vec<Vec<u32>>, String> {
        let mut worlds = bundles.iter().map(|p| load(p, inputs)).collect::<Result<Vec<_>, _>>()?;
        let mut digests = vec![Vec::new(); worlds.len()];
        let n = worlds[0].1.frames.len().min(ticks);
        let mut step = |k: usize, t: usize| -> Result<(), String> {
            let (scene, log) = &mut worlds[k];
            one_tick(&mut scene.world, &scene.data, log, t)?;
            digests[k].push(sim::digest::digest(&scene.world, &scene.data));
            Ok::<(), String>(())
        };
        if in_turns {
            (0..n).try_for_each(|t| (0..bundles.len()).try_for_each(|k| step(k, t)))?;
        } else {
            (0..bundles.len()).try_for_each(|k| (0..n).try_for_each(|t| step(k, t)))?;
        }
        Ok(digests)
    };
    let threaded = |bundles: &[&str], in_turns: bool| {
        std::thread::scope(|s| s.spawn(|| run(bundles, in_turns)).join().map_err(|_| "a run panicked".to_string())?)
    };
    let first = |x: &[u32], y: &[u32]| x.iter().zip(y).position(|(p, q)| p != q).map(|t| t + 1);
    let fresh = [threaded(&[a], false)?.remove(0), threaded(&[b], false)?.remove(0)];
    let Some(matter) = first(&fresh[0], &fresh[1]) else {
        return Err("the two bundles run the same: nothing is tested".into());
    };
    let mut leaks = Vec::new();
    for (name, order, in_turns) in [("a then b", [0, 1], false), ("b then a", [1, 0], false), ("in turns", [0, 1], true)] {
        let got = threaded(&order.map(|k| [a, b][k]), in_turns)?;
        for (d, k) in got.iter().zip(order) {
            if let Some(t) = first(d, &fresh[k]) {
                leaks.push(format!("{}: world {} differs from a fresh run at tick {}", name, ["a", "b"][k], t));
            }
        }
    }
    if !leaks.is_empty() {
        return Err(format!("TWO WORLDS MISMATCH (native): {}", leaks.join("; ")));
    }
    println!("TWO WORLDS OK (native): {} ticks, both orders and in turns (the bundles differ from tick {})",
        fresh[0].len(), matter);
    Ok(())
}

/// The text of the tables of a bundle, that of its room, and what a room of them must be: loaded and played as one whole.
struct Halves {
    tables: String,
    room: serde_json::Value,
    whole: Played,
    inputs: String,
}

/// A room as it was loaded, with all its numbers, and after each tick; and all of it at the end.
#[derive(PartialEq)]
struct Played {
    data: String,
    loaded: String,
    /// The hash of the state, the digest, what was dropped.
    ticks: Vec<(u64, u32, Vec<Dropped>)>,
    end: String,
}

/// A room that plays its log.
struct Playing {
    scene: sim::scene::Scene,
    log: sim::inputs::InputLog,
    p: Played,
}

impl Playing {
    fn new(mut scene: sim::scene::Scene, inputs: &str) -> Result<Playing, String> {
        let p = Played { data: scene.data.for_good_text(), loaded: sim::state::text(&scene.world), ticks: Vec::new(), end: String::new() };
        let log = sim::inputs::InputLog::from_json(inputs, &mut scene.data)?;
        Ok(Playing { scene, log, p })
    }

    /// The next tick; whether there was one.
    fn tick(&mut self) -> Result<bool, String> {
        let Playing { scene: s, log, p } = self;
        if p.ticks.len() < log.frames.len() {
            let dropped = one_tick(&mut s.world, &s.data, log, p.ticks.len())?;
            p.ticks.push((sim::state::hash(&s.world), sim::digest::digest(&s.world, &s.data), dropped));
            return Ok(true);
        }
        p.end = sim::state::text(&s.world);
        Ok(false)
    }

    fn all(mut self) -> Result<Played, String> {
        while self.tick()? {}
        Ok(self.p)
    }

    /// Only its beginning, after which `end` is empty.
    fn begin(mut self) -> Result<Played, String> {
        for _ in 0..300 { self.tick()?; }
        Ok(self.p)
    }
}

impl Played {
    /// Where it is not `want`.
    fn unlike(&self, want: &Played) -> Option<String> {
        if self.data != want.data { return Some("in what stays of the bundle".into()); }
        if let Some(what) = sim::state::first_difference(&self.loaded, &want.loaded) { return Some(format!("as it was loaded: {what}")); }
        if let Some(t) = self.ticks.iter().zip(&want.ticks).position(|(a, b)| a != b) { return Some(format!("at tick {}", t + 1)); }
        let whole = self.ticks.len() == want.ticks.len();
        (whole && !self.end.is_empty() && self.end != want.end || !whole && !self.end.is_empty()).then(|| "at the end".into())
    }
}

/// A bundle in two texts, its tables and its room, against the same in one: the load with all its numbers, the state, the digest and the
/// dropped inputs at every tick, and the state at the end. All rooms are on ONE set of tables, one after the other and in turns: the bundle's,
/// those of `more` (<bundle> <inputs> ..., of the same data: its baselines), and the bundle's again after a room that was refused at
/// its first check, one refused at its last, and one that ended in the middle of a rollback.
fn apart(bundle: &str, inputs: &str, more: &[String]) -> Result<(), String> {
    let read = |f: &str| fs::read_to_string(f).map_err(|e| format!("{f}: {e}"));
    let halves = |bundle: &str, inputs: &str| -> Result<Halves, String> {
        let (text, inputs) = (read(bundle)?, read(inputs)?);
        let whole = std::thread::scope(|s| s.spawn(|| Playing::new(sim::scene::load_bundle(&text)?, &inputs)?.all()).join().map_err(|_| "a run panicked".to_string())?)?;
        let mut room: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let mut tables = sim::scene::take_tables(&mut room);
        // (What a caller says of its data. Here its length and a sum of it: whoever is given to this has rooms of one scene.)
        let said = tables.to_string();
        let id = format!("{} {}", said.len(), said.bytes().fold(0u64, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3)));
        tables["dataId"] = id.clone().into();
        room["dataId"] = id.into();
        Ok(Halves { tables: tables.to_string(), room, whole, inputs })
    };
    let first = halves(bundle, inputs)?;
    let more = more.chunks(2).map(|c| halves(&c[0], c.get(1).ok_or("<bundle> <inputs> ...")?)).collect::<Result<Vec<_>, _>>()?;
    let tables = sim::scene::load_tables(&first.tables)?;
    let made = |h: &Halves| Playing::new(sim::scene::load_room(&h.room.to_string(), &tables)?, &h.inputs);
    let same = |what: &str, h: &Halves, p: &Played| p.unlike(&h.whole).map_or(Ok(()), |why| Err(format!("APART MISMATCH: {what}, unlike the whole bundle {why}")));
    let refused = |what: &str, room: &serde_json::Value, says: &str| match sim::scene::load_room(&room.to_string(), &tables) {
        Ok(_) => Err(format!("APART: {what} is taken")),
        Err(e) if e.contains(says) => Ok(()),
        Err(e) => Err(format!("APART: {what}: {e}")),
    };
    same("the first room", &first, &made(&first)?.all()?)?;
    for (k, h) in more.iter().enumerate() {
        same(&format!("room {} on the same tables", k + 2), h, &made(h)?.all()?)?;
    }
    same("the first room after the others", &first, &made(&first)?.begin()?)?;

    let mut early = first.room.clone();
    early["dataId"] = "another".into();
    refused("a room of other data", &early, "of the data")?;
    same("a room after one that was refused at its first check", &first, &made(&first)?.begin()?)?;
    let mut late = first.room.clone();
    // (A genesis is refused for it by the last check there is, a baseline as its entities are read.)
    if let Some(c) = late.pointer_mut("/genesis/entities/0/components") { c["NoSuchComponent"] = 1.into(); }
    if let Some(c) = late.pointer_mut("/baseline/entities/0/components").and_then(|c| c.as_array_mut()) { c.push(serde_json::json!(["NoSuchComponent", 1, "wire"])); }
    let empty = late == first.room;
    if !empty {
        refused("a room with a component that nobody knows", &late, "NoSuchComponent")?;
        same("a room after one that was refused for an entity", &first, &made(&first)?.begin()?)?;
    }

    // (Back to the middle, its inputs again, and gone within a tick.)
    let mut gone = made(&first)?;
    let (n, mid) = (gone.log.frames.len(), gone.log.frames.len() / 2);
    let mut back = gone.scene.world.snapshot();
    for t in 0..(mid + 20).min(n) {
        if t == mid { back = gone.scene.world.snapshot(); }
        gone.tick()?;
    }
    gone.scene.world.restore_from(&back);
    for t in mid..(mid + 7).min(n) { one_tick(&mut gone.scene.world, &gone.scene.data, &gone.log, t)?; }
    if mid + 7 < n { gone.log.apply(&mut gone.scene.world, &gone.scene.data, mid + 7)?; }
    drop(gone);
    same("a room after one that ended within a rollback", &first, &made(&first)?.begin()?)?;

    // In turns, each at its own tick.
    let of: Vec<&Halves> = std::iter::once(&first).chain(&more).chain([&first]).collect();
    let mut rooms = of.iter().map(|h| made(h)).collect::<Result<Vec<_>, _>>()?;
    let (last, others) = rooms.split_last_mut().expect("two");
    for _ in 0..n / 3 { last.tick()?; }
    let mut on = true;
    while on {
        on = last.tick()?;
        for r in others.iter_mut() { on |= r.tick()?; }
    }
    for (h, r) in of.iter().zip(&rooms) { same("rooms in turns", h, &r.p)?; }
    println!("APART OK: {} rooms on one set of tables, one after the other and in turns, each as its whole bundle for all of its ticks ({n} the first){}", 1 + more.len(),
        if empty { "; no room refused for an entity, for there is none" } else { "" });
    Ok(())
}

/// Whether the bundle `a` and the dump `b` load as the same room: all of the state, each name written out, and the digest.
fn same_room(a: &str, b: &str) -> Result<(), String> {
    let of = |f: &str, load: fn(&str) -> Result<sim::scene::Scene, String>| -> Result<(String, u32), String> {
        let text = fs::read_to_string(f).map_err(|e| e.to_string())?;
        let s = load(&text).map_err(|e| format!("{f}: {e}"))?;
        Ok((sim::state::ByName::default().text(&s.world, &s.data), sim::digest::digest(&s.world, &s.data)))
    };
    let (a, b) = (of(a, sim::scene::load_bundle)?, of(b, sim::scene::load_dump)?);
    match sim::state::first_difference(&a.0, &b.0) {
        Some(what) => Err(format!("ANOTHER ROOM: {what}")),
        None if a.1 != b.1 => Err("ANOTHER ROOM: the digest".into()),
        None => { println!("THE SAME ROOM"); Ok(()) }
    }
}

/// Per-system time of a straight run from genesis, repeated `reps` times
/// (build with `--features systime`; without it only the total is shown).
fn profile(bundle: &str, inputs: &str, reps: Option<&String>) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let reps: usize = reps.map(|s| s.parse().unwrap_or(20)).unwrap_or(20);
    let genesis = scene.world.snapshot();
    let mut ticks = 0u64;
    let mut ent = 0usize;
    // one untimed warm-up pass
    for t in 0..log.frames.len() {
        one_tick(&mut scene.world, &scene.data, &log, t)?;
    }
    #[cfg(feature = "systime")]
    let _ = sim::prof::take();
    let t0 = std::time::Instant::now();
    for _ in 0..reps {
        scene.world.restore_from(&genesis);
        for t in 0..log.frames.len() {
            one_tick(&mut scene.world, &scene.data, &log, t)?;
            ticks += 1;
            ent += scene.world.entities.len();
        }
    }
    let total = t0.elapsed().as_secs_f64() * 1e6;
    println!("{} ticks, mean {:.1} entities, total {:.2} us/tick", ticks, ent as f64 / ticks as f64,
        total / ticks as f64);
    #[cfg(feature = "systime")]
    {
        let rows = sim::prof::take();
        let sum: f64 = rows.iter().filter(|r| !r.0.starts_with(' ')).map(|r| r.1.as_secs_f64()).sum::<f64>() * 1e6;
        println!("timed systems sum {:.2} us/tick (timer overhead included)", sum / ticks as f64);
        let mut rows = rows;
        rows.sort_by(|a, b| b.1.cmp(&a.1));
        for (n, d, c) in rows {
            let us = d.as_secs_f64() * 1e6;
            println!("{:>9.3} us/tick {:>5.1}%  {:>8} calls  {}", us / ticks as f64, 100.0 * us / sum, c, n);
        }
    }
    Ok(())
}

/// A client's loop: inputs, step, snapshot into a ring; every 10 ticks back by
/// 10 and forth again (bench/step_cost.mjs is this in wasm). `safe`: `try_step`,
/// with the ring's last snapshot to go back to.
fn stepcost(bundle: &str, inputs: &str, safe: bool, passes: Option<&String>) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let (w, data) = (&mut scene.world, &scene.data);
    // `ring[t % RING]`: the world before tick t.
    const RING: usize = 16;
    let genesis = w.snapshot();
    let mut ring = vec![genesis.clone(); RING];
    for _ in 0..passes.map_or(1, |p| p.parse().unwrap()) {
        w.restore_from(&genesis);
        w.snapshot_into(&mut ring[0]);
        for from in (0..log.frames.len()).step_by(10) {
            let to = (from + 10).min(log.frames.len());
            for again in [false, true] {
                if again {
                    w.restore_from(&ring[from % RING]);
                }
                for t in from..to {
                    log.apply(w, data, t).unwrap();
                    if safe {
                        sim::try_step(w, data, &ring[t % RING])?;
                    } else {
                        sim::step_raw(w, data);
                    }
                    w.snapshot_into(&mut ring[(t + 1) % RING]);
                }
            }
        }
    }
    println!("{:08x}", sim::digest::digest(w, data));
    Ok(())
}

/// A straight run in which every list must have one owner after each tick's inputs and each
/// step (`World::check_lists`), beside the same room whose pools are stirred every few ticks
/// (`World::shuffle_lists`): trace, digest and state must stay the same. Prints how long lists
/// get and how often they cross their inline size.
fn lists(bundle: &str, inputs: &str) -> Result<(), String> {
    use std::collections::BTreeMap;
    let (mut scene, log) = load(bundle, inputs)?;
    let (mut other, _) = load(bundle, inputs)?;
    let (w, data) = (&mut scene.world, &scene.data);
    w.check_lists().map_err(|e| format!("genesis: {}", e))?;
    #[derive(Default)]
    struct Count { inline: usize, longest: usize, out: usize, back: usize }
    let mut counts: BTreeMap<&'static str, Count> = BTreeMap::new();
    // By entity and list: whether it was in a pool. (A list that is new to an entity was not.)
    let mut were: BTreeMap<(String, &'static str), bool> = BTreeMap::new();
    let mut most = 0;
    for t in 0..=log.frames.len() {
        let mut now = BTreeMap::new();
        w.each_list(|uuid, l| {
            let c = counts.entry(l.name).or_default();
            c.inline = l.inline;
            c.longest = c.longest.max(l.len);
            let key = (format!("{:?}", uuid), l.name);
            let was = were.get(&key).copied().unwrap_or(false);
            c.out += (t > 0 && !was && l.at.is_some()) as usize;
            c.back += (was && l.at.is_none()) as usize;
            now.insert(key, l.at.is_some());
        });
        were = now;
        most = most.max(w.spilled().0);
        if t == log.frames.len() {
            break;
        }
        checked_tick(w, data, &log, t)?;
        let o = &mut other.world;
        if t % 5 == 0 {
            o.shuffle_lists(t);
            o.check_lists().map_err(|e| format!("shuffled before tick {}: {}", t + 1, e))?;
        }
        log.apply(o, &other.data, t)?;
        if t % 7 == 3 {
            o.shuffle_lists(t + 1);
        }
        sim::step_raw(o, &other.data);
        o.fault.take();
        let at = t as u64 + 1;
        for (what, same) in [
            ("trace", sim::trace::trace_line(w, data, at) == sim::trace::trace_line(o, &other.data, at)),
            ("digest", sim::digest::digest_full(w, data) == sim::digest::digest_full(o, &other.data)),
            ("state", sim::state::hash(w) == sim::state::hash(o)),
        ] {
            if !same {
                return Err(format!("tick {}: with the pools shuffled it is unlike the straight run in {}", t + 1, what));
            }
        }
    }
    println!("LISTS OK: {} ticks, the same with the pools shuffled; in the pools at once: {} at most, {} at the end",
        log.frames.len(), most, w.spilled().0);
    for (name, c) in counts {
        println!("  {}: {} entries at most ({} inline); into a pool {} times, back inline {} times", name, c.longest, c.inline, c.out, c.back);
    }
    Ok(())
}

/// `one_tick`, with each list's owner, and what each ship asks of the flags, looked for after the inputs and after the step.
fn checked_tick(w: &mut sim::world::World, data: &sim::data::Data, log: &sim::inputs::InputLog, t: usize) -> Result<(), String> {
    log.apply(w, data, t)?;
    w.check_lists().and_then(|_| sim::flags::check(w, data)).map_err(|e| format!("tick {}'s inputs: {}", t + 1, e))?;
    sim::step_raw(w, data);
    if let Some(what) = w.fault.take() {
        return Err(format!("tick {} is void: {}", t + 1, what));
    }
    w.check_lists().and_then(|_| sim::flags::check(w, data)).map_err(|e| format!("tick {}: {}", t + 1, e))
}

/// A room that lives long, without a restore, which would sweep a leak away: the scene's inputs
/// `laps` times over, for scenes whose pilots have all gone by the end (caps_days). No list may be
/// without its owner, and the pools may not grow past what the first half of the laps made of them.
fn days(bundle: &str, inputs: &str, laps: &str) -> Result<(), String> {
    let laps: usize = laps.parse().map_err(|_| "days <bundle> <inputs> <laps>")?;
    let (mut scene, log) = load(bundle, inputs)?;
    let mut held = Vec::new();
    for lap in 0..laps {
        for t in 0..log.frames.len() {
            checked_tick(&mut scene.world, &scene.data, &log, t).map_err(|e| format!("lap {}, {}", lap + 1, e))?;
        }
        held.push(scene.world.spilled());
    }
    let (half, end) = (held[laps / 2], held[laps - 1]);
    if half.1 != end.1 {
        return Err(format!("the pools hold {} bytes after {} laps and {} after {}", half.1, laps / 2 + 1, end.1, laps));
    }
    println!("DAYS OK: {} ticks; the pools have {} bytes, as after half of them; {} lists in use at the end",
        laps * log.frames.len(), end.1, end.0);
    Ok(())
}

/// Snapshot memory: a straight run from genesis, then three passes that
/// restore every 50 ticks and resimulate, snapshotting every tick into a
/// ring of `ring` slots (360 like RollbackSimulation); reports the bytes a
/// slot holds (len) and allocates (capacity).
fn memprobe(bundle: &str, inputs: &str, ring: Option<&String>) -> Result<(), String> {
    use sim::snapshot::Snapshot;
    use sim::world::Entity;
    use sim::components::ShipParts;
    let (mut scene, log) = load(bundle, inputs)?;
    let ring: usize = ring.map(|s| s.parse().unwrap_or(360)).unwrap_or(360);
    let genesis = scene.world.snapshot();
    let mut slots: Vec<Option<Snapshot>> = (0..ring).map(|_| None).collect();
    let (mut ri, mut size) = (0, 0);
    let mut snap = |w: &sim::world::World, slots: &mut Vec<Option<Snapshot>>, ri: &mut usize| {
        w.snapshot_in(&mut slots[*ri], &mut size);
        *ri = (*ri + 1) % ring;
    };
    // What a World::clone_from ring (the old snapshot) would hold, for scale.
    let (mut full_b, mut full_n) = (0usize, 0usize);
    let (es, ps) = (std::mem::size_of::<Entity>(), std::mem::size_of::<ShipParts>());
    for pass in 0..4 {
        scene.world.restore_from(&genesis);
        for t in 0..log.frames.len() {
            one_tick(&mut scene.world, &scene.data, &log, t)?;
            snap(&scene.world, &mut slots, &mut ri);
            full_b += scene.world.entities.len() * es + scene.world.ship_parts.len() * ps;
            full_n += 1;
            if pass > 0 && t % 50 == 49 && t + 1 < log.frames.len() {
                // a rollback: rerun the last 30 ticks from a fresh copy
                let back = &slots[(ri + ring - 30) % ring];
                if let Some(b) = back { let b = b.clone(); scene.world.restore_from(&b); }
                for f in t + 1 - 29..=t {
                    one_tick(&mut scene.world, &scene.data, &log, f)?;
                    snap(&scene.world, &mut slots, &mut ri);
                }
            }
        }
    }
    let (mut len_b, mut cap_b, mut n) = (0usize, 0usize, 0usize);
    for s in slots.iter().flatten() {
        n += 1;
        len_b += s.len();
        cap_b += s.capacity() + std::mem::size_of::<Snapshot>();
    }
    println!("memprobe: {} slots; per snapshot: live {:.0} KB, allocated {:.0} KB; ring total {:.1} MiB \
              (a World::clone_from snapshot: live {:.0} KB; Entity {} B, ShipParts {} B)",
        n, len_b as f64 / n as f64 / 1024.0, cap_b as f64 / n as f64 / 1024.0,
        cap_b as f64 / 1048576.0, full_b as f64 / full_n as f64 / 1024.0, es, ps);
    // (To stderr: quick_native.sh keeps the line above.)
    eprintln!("sizes: ShipParts {} B, MissionState {} B, Components {} B", ps,
        std::mem::size_of::<sim::systems::missions::MissionState>(), std::mem::size_of::<sim::components::Components>());
    let w = &scene.world;
    let mut in_pools = std::collections::BTreeSet::new();
    w.each_list(|u, l| if l.at.is_some() { in_pools.insert(format!("{:?}", u)); });
    eprintln!("spill: {} of {} ships have {} lists in the pools, of {:.1} KB",
        in_pools.len(), w.entities.iter().filter(|e| e.c.parts.is_some()).count(), w.spilled().0, w.spilled().1 as f64 / 1024.0);
    Ok(())
}

/// Pads the world to `target` entities by duplicating its entities
/// round-robin under fresh ids (never stepped afterwards).
fn pad_world(w: &mut sim::world::World, target: usize) {
    let base = w.entities.len();
    let mut i = 0;
    while w.entities.len() < target {
        let mut c = w.entities[i % base].c;
        // A copied ship gets its own parts slot, as a real ship would.
        let own = c.parts.take().map(|h| {
            use sim::spill::{Owns, Pools};
            let mut from = sim::spill::Spill::default();
            from.copy_from(&w.ship_parts.spill);
            // (Of a copy of the pools: `dup` reads and writes them.)
            let (p, s) = w.ship_parts.split(h);
            p.dup(&from, s)
        });
        let parts = own.unwrap_or(sim::components::ShipParts::EMPTY);
        let uuid = w.mint(sim::world::IdKind::Projectile);
        w.insert_with_parts(uuid, c, parts);
        i += 1;
    }
}

fn snapbench(bundle: &str, inputs: &str, tick: &str, entities: &str,
             iters: Option<&String>) -> Result<(), String> {
    let (mut scene, log) = load(bundle, inputs)?;
    let tick: usize = tick.parse().map_err(|_| "tick")?;
    let target: usize = entities.parse().map_err(|_| "entities")?;
    let iters: usize = iters.map(|s| s.parse().unwrap_or(10000)).unwrap_or(10000);
    for t in 0..tick {
        one_tick(&mut scene.world, &scene.data, &log, t)?;
    }
    let w = &mut scene.world;
    pad_world(w, target);
    let ships = w.entities.iter().filter(|e| e.c.kind == sim::components::Kind::Ship).count();
    let mut snap = w.snapshot();
    let t0 = std::time::Instant::now();
    for _ in 0..iters {
        w.snapshot_into(&mut snap);
        w.restore_from(&snap);
        std::hint::black_box(&snap);
    }
    let dt = t0.elapsed();
    let t1 = std::time::Instant::now();
    for _ in 0..iters {
        w.snapshot_into(&mut snap);
        std::hint::black_box(&snap);
    }
    let enc = t1.elapsed().as_secs_f64() * 1e6 / iters as f64;
    let t2 = std::time::Instant::now();
    for _ in 0..iters {
        w.restore_from(&snap);
        std::hint::black_box(&w);
    }
    let dec = t2.elapsed().as_secs_f64() * 1e6 / iters as f64;
    let mut copy = w.clone();
    let t3 = std::time::Instant::now();
    for _ in 0..iters {
        copy.clone_from(w);
        std::hint::black_box(&copy);
    }
    let cl = t3.elapsed().as_secs_f64() * 1e6 / iters as f64;
    println!("snapbench: snapshot {:.2} us, restore {:.2} us (World::clone_from, the phase 1 snapshot: {:.2} us)",
        enc, dec, cl);
    println!("snapbench: {} entities ({} ships, {} ship-part slots), size_of::<Components>() = {} B, \
              snapshot+restore {:.2} us (mean of {}), snapshot {} B",
             w.entities.len(), ships, w.ship_parts.len(), std::mem::size_of::<sim::components::Components>(),
             dt.as_secs_f64() * 1e6 / iters as f64, iters, snap.len());
    Ok(())
}

/// Differential-test helper: reads lines "fn hexA [hexB]" and writes the
/// result bits per line (rust/ts_harness/detmath_diff.mjs compares them
/// against the TS kernels).
fn detmath_cmd(input: &str, output: &str) -> Result<(), String> {
    use sim::math::wrap;
    let text = fs::read_to_string(input).map_err(|e| e.to_string())?;
    let mut out = String::new();
    let h = |s: &str| f64::from_bits(u64::from_str_radix(s, 16).unwrap());
    for line in text.lines() {
        let p: Vec<&str> = line.split(' ').collect();
        let a = h(p[1]);
        let b = if p.len() > 2 { h(p[2]) } else { 0.0 };
        let r = match p[0] {
            "sin" => detmath::sin(a), "cos" => detmath::cos(a), "tan" => detmath::tan(a),
            "atan" => detmath::atan(a), "atan2" => detmath::atan2(a, b),
            "asin" => detmath::asin(a), "acos" => detmath::acos(a),
            "exp" => detmath::exp(a), "log" => detmath::log(a), "pow" => detmath::pow(a, b),
            "hypot" => detmath::hypot(a, b), "sqrt" => detmath::sqrt(a), "floor" => detmath::floor(a),
            "trunc" => detmath::trunc(a), "wrap" => wrap(a),
            f => return Err(format!("unknown fn {}", f)),
        };
        out.push_str(&format!("{:016x}\n", r.to_bits()));
    }
    fs::write(output, out).map_err(|e| e.to_string())
}

/// Every ship of a scene that TS completed (`<bundle>.ships.json`, beside `<bundle>.json`) against the engine's own derivation
/// (sim::derive_check).
///
/// `expected`, with that file's own `refusedShips`: a part of the reason of each ship that is rightly refused. Exits 1 on a difference, on a
/// refusal none of them names, and on one of them that names no refusal.
fn derive(bundle: &str, expected: &[String]) -> Result<(), String> {
    let text = fs::read_to_string(bundle).map_err(|e| e.to_string())?;
    let mut scene = sim::scene::load_bundle(&text)?;
    // (TypeScript's own ships, which the harness wrote beside the bundle.)
    let beside = format!("{}.ships.json", bundle.strip_suffix(".json").ok_or("a bundle's name ends in .json")?);
    let b: serde_json::Value = serde_json::from_str(&fs::read_to_string(&beside).map_err(|e| format!("{beside}: {e}"))?).map_err(|e| e.to_string())?;
    let r = sim::derive_check::check(&b, &mut scene.data)?;
    println!("derive: {} ships, {} differences", r.ships, r.differences.len());
    for d in &r.differences {
        println!("  {}", d);
    }
    let mut bad = !r.differences.is_empty();
    let own = b["refusedShips"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from));
    let expected: Vec<String> = expected.iter().cloned().chain(own).collect();
    for d in &r.refused {
        let known = expected.iter().any(|e| d.contains(e.as_str()));
        println!("{} {}", if known { "REFUSED" } else { "NOT EXPECTED: REFUSED" }, d);
        bad |= !known;
    }
    for e in expected.iter().filter(|e| !r.refused.iter().any(|d| d.contains(e.as_str()))) {
        println!("NOT EXPECTED: nothing is refused for {:?}", e);
        bad = true;
    }
    if bad { std::process::exit(1) } else { Ok(()) }
}

/// The bundle's hull templates against the ones scene_hulls derives from
/// the data files under `root`. Exits 1 on any difference beyond the sign
/// of zero (the TS bundle writer's JSON.stringify writes the hulls' -0 as
/// 0; the TS simulation reads them in memory, -0 kept, as the derived
/// templates do).
fn hulls_check(bundle: &str, root: &str, plugins: bool) -> Result<(), String> {
    let b: serde_json::Value = serde_json::from_str(&fs::read_to_string(bundle).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let from_bundle = sim::collision::HullData::from_json(&b["hulls"]["spriteSheets"])?;
    let derived = scene_hulls::derive(&b["gameData"], &novaparse::FsSource, root, plugins)?;
    let c = scene_hulls::compare(&from_bundle, &derived);
    println!(
        "hulls-check: {} templates, {} frames, {} numbers; {} differ only in the sign of zero; {} other differences",
        c.templates, c.frames, c.numbers, c.zero_sign_only, c.differences.len()
    );
    for d in &c.differences {
        println!("  {}", d);
    }
    if !c.differences.is_empty() {
        std::process::exit(1);
    }
    Ok(())
}
