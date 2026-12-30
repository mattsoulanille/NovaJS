//! `pilots <bundle.json> <inputs.json> [ticks a piece]`: a room that thousands of pilots pass through
//! (`scene.visitors`; rust/pilots.sh; DESIGN_CAPS.md 11.5), played by engines side by side:
//!
//! - `whole` reads the log at once, as every other check does, and frees nothing;
//! - `never` reads it in pieces, as a room gets it, and frees nothing;
//! - `always` frees after every tick, with no way back;
//! - `back` gives its numbers in another order and goes back all the time: every sixth tick it runs ahead without the players'
//!   inputs, frees while it is there, and returns to a tick before that, up to twelve back.
//!
//! After every tick, also one played again, trace, digest, dropped inputs and the whole state (by name: `sim::state::ByName`)
//! must be `whole`'s. In `always` and `back` no table, nor the memory, may be longer in any later piece
//! than in the second and third (the first starts with an empty room), but for a twentieth, and in `back` for one of the
//! blocks its numbers are given in; in `never` they are. Not counted is the cache of posed hulls, which fills up to its
//! own limit however few the pilots are.

use serde_json::{json, Value};
use sim::inputs::InputLog;
use sim::reused::TABLES;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::VecDeque;
use std::fmt::Write;

/// Counts what each thread holds: an engine keeps to its own.
struct Counting;

thread_local! {
    static HELD: Cell<isize> = const { Cell::new(0) };
}

fn count(by: isize) {
    // (Not while the thread ends.)
    let _ = HELD.try_with(|h| h.set(h.get() + by));
}

// SAFETY: `System`'s.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        count(l.size() as isize);
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        count(-(l.size() as isize));
        System.dealloc(p, l)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

const WINDOW: usize = 12;
const AGAIN: usize = 6;

#[derive(Clone, Copy, PartialEq, Debug)]
enum How { Whole, Never, Always, Back }

/// Trace, digest, whole state, dropped inputs, each as a hash.
type Row = [u64; 4];
const WHAT: [&str; 4] = ["trace", "digest", "state", "dropped inputs"];

/// The most there was in one piece of the log: each table's length, and the bytes held.
type Most = ([(&'static str, usize); TABLES], isize);

struct Room {
    s: sim::scene::Scene,
    log: InputLog,
    names: sim::state::ByName,
    text: String,
    rows: Vec<Row>,
    played: usize,
}

impl Room {
    /// Tick `t`, and what it leaves.
    fn play(&mut self, t: usize) -> Result<(), String> {
        let dropped = self.log.apply(&mut self.s.world, &self.s.data, t)?;
        sim::step_raw(&mut self.s.world, &self.s.data);
        if let Some(what) = self.s.world.fault.take() {
            return Err(format!("tick {} is void: {}", t + 1, what));
        }
        self.s.world.check_lists()?;
        let (w, d) = (&self.s.world, &self.s.data);
        let mut hash = |line: &dyn std::fmt::Debug| {
            use std::hash::{DefaultHasher, Hash, Hasher};
            self.text.clear();
            write!(self.text, "{:?}", line).expect("a string takes everything");
            let mut h = DefaultHasher::new();
            self.text.hash(&mut h);
            h.finish()
        };
        let row = [hash(&sim::trace::trace_line(w, d, t as u64 + 1)), hash(&sim::digest::digest_full(w, d)), self.names.hash(w, d), hash(&dropped)];
        self.played += 1;
        if t < self.rows.len() {
            return if self.rows[t] == row { Ok(()) } else { Err(format!("tick {}, played again, is not as it was", t + 1)) };
        }
        self.rows.push(row);
        Ok(())
    }
}

/// Plays `n` ticks. `whole`: all as one piece. `at`: where each further one of `pieces` begins.
fn engine(how: How, bundle: &str, whole: &str, pieces: &[String], at: &[u64], n: usize) -> Result<(Vec<Row>, Vec<Most>, usize), String> {
    sim::reused::scramble(how == How::Back);
    let mut s = sim::scene::load_bundle(bundle)?;
    sim::check_system_order(&s.system_order)?;
    let log = InputLog::from_json(if how == How::Whole { whole } else { &pieces[0] }, &mut s.data)?;
    let mut r = Room { s, log, names: Default::default(), text: String::with_capacity(1 << 20), rows: Vec::with_capacity(n), played: 0 };
    // (snaps[k] is the world before tick t - snaps.len() + 1 + k; the last is the present.)
    let mut snaps = VecDeque::from([r.s.world.snapshot()]);
    let mut oldest = r.s.world.clone();
    let mut all: Vec<Most> = Vec::new();
    let mut next = 0;
    let mut most: Most = (r.s.data.table_lengths().map(|t| (t.0, 0)), 0);
    for t in 0..n {
        if how != How::Whole && at.get(next) == Some(&(t as u64)) {
            next += 1;
            let none = (most.0.map(|x| (x.0, 0)), 0);
            all.push(std::mem::replace(&mut most, none));
            if how == How::Back {
                // (As a caller would who is about to read more: the last who came is further back than the oldest of these.)
                oldest.restore_from(&snaps[0]);
                sim::unused::free(&mut r.s.data, &mut r.log, t + 1 - snaps.len(), &oldest, &r.s.world, &());
            }
            r.log.read_on(&pieces[next], &mut r.s.data)?;
        }
        r.play(t)?;
        match how {
            How::Whole | How::Never => {}
            How::Always => {
                sim::unused::free(&mut r.s.data, &mut r.log, t + 1, &r.s.world, &r.s.world, &());
            }
            How::Back => {
                snaps.push_back(r.s.world.snapshot());
                if snaps.len() > WINDOW + 1 {
                    snaps.pop_front();
                }
                let from = t + 2 - snaps.len();
                if t % AGAIN == AGAIN - 1 {
                    // On without the inputs to come, and there everything is freed that neither this nor the oldest names.
                    let k = t / AGAIN;
                    for _ in 0..1 + 5 * k % WINDOW {
                        sim::step_raw(&mut r.s.world, &r.s.data);
                        if r.s.world.fault.take().is_some() {
                            break;
                        }
                    }
                    oldest.restore_from(&snaps[0]);
                    sim::unused::free(&mut r.s.data, &mut r.log, from, &oldest, &r.s.world, &());
                    let to = (7 * k) % snaps.len();
                    r.s.world.restore_from(&snaps[to]);
                    r.s.world.check_lists()?;
                    for again in from + to..=t {
                        r.play(again)?;
                    }
                }
            }
        }
        for (m, x) in most.0.iter_mut().zip(r.s.data.table_lengths()) {
            m.1 = m.1.max(x.1);
        }
        most.1 = most.1.max(HELD.get() - sim::systems::combat::pose_cache_bytes() as isize);
    }
    all.push(most);
    Ok((r.rows, all, r.played))
}

fn main() {
    if let Err(e) = run() {
        println!("PILOTS FAILED: {}", e);
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [b, i] = [0, 1].map(|k| args.get(k).ok_or("usage: pilots <bundle.json> <inputs.json> [ticks a piece]")
        .and_then(|f| Ok(std::fs::read_to_string(f).map_err(|_| "a file that cannot be read")?)));
    let (bundle, whole) = (b?, i?);
    let inputs: Value = serde_json::from_str(&whole).map_err(|e| e.to_string())?;
    let piece = args.get(2).map_or(Ok(1500), |s| s.parse::<u64>()).map_err(|e| e.to_string())?;
    let n = inputs["frames"].as_array().ok_or("frames")?.len();
    let comes = |t: u64, r: &Value| r["tick"] == t && r["inputs"].as_array().is_some_and(|i| i.iter().any(|i| i["kind"] == "addEntity"));
    let records = inputs["records"].as_array().ok_or("records")?;
    // Each piece begins with an entrant, and none came so shortly before that `back` still goes back over it.
    let entrants: Vec<u64> = { let mut e: Vec<u64> = records.iter().filter_map(|r| r["tick"].as_u64().filter(|t| comes(*t, r))).collect(); e.sort(); e.dedup(); e };
    let mut at: Vec<u64> = Vec::new();
    for w in entrants.windows(2) {
        if w[1] - w[0] > WINDOW as u64 + 1 && w[1] >= at.last().unwrap_or(&0) + piece {
            at.push(w[1]);
        }
    }
    let of = |r: &Value| at.partition_point(|t| *t <= r["tick"].as_u64().expect("a tick"));
    let pieces: Vec<String> = (0..=at.len()).map(|k| json!({"ships": [], "frames": [],
        "records": records.iter().filter(|r| of(r) == k).collect::<Vec<_>>()}).to_string()).collect();
    if pieces.len() < 4 {
        return Err(format!("{} pieces: too short a log to say whether anything grows", pieces.len()));
    }
    let different = records.iter().flat_map(|r| r["inputs"].as_array().into_iter().flatten()).filter(|i| i["kind"] == "addEntity")
        .filter_map(|i| i["uuid"].as_str()).collect::<std::collections::BTreeSet<_>>().len();
    let hows = [How::Whole, How::Never, How::Always, How::Back];
    let mut done = std::thread::scope(|s| {
        let all = hows.map(|how| {
            let (bundle, whole, pieces, at) = (&bundle, &whole, &pieces, &at);
            s.spawn(move || engine(how, bundle, whole, pieces, at, n).map_err(|e| format!("{:?}: {}", how, e)))
        });
        all.map(|t| t.join().unwrap_or_else(|_| Err("an engine panicked".into())))
    }).into_iter().collect::<Result<Vec<_>, _>>()?;
    let want = std::mem::take(&mut done[0].0);
    for (how, (rows, _, played)) in hows.iter().zip(&done).skip(1) {
        if let Some(t) = (0..n).find(|&t| rows[t] != want[t]) {
            let what: Vec<&str> = (0..4).filter(|&k| rows[t][k] != want[t][k]).map(|k| WHAT[k]).collect();
            return Err(format!("{:?} after tick {}: unlike Whole in {}", how, t + 1, what.join(", ")));
        }
        println!("{:?}: {} ticks, {} played: trace, digest, state and dropped inputs of each are Whole's", how, n, played);
    }
    // The last piece ends with nobody there: that is no measure, and no exception either.
    let mut bad = Vec::new();
    for (how, (_, most, _)) in hows.iter().zip(&done).skip(1) {
        let early = |f: &dyn Fn(&Most) -> isize| f(&most[1]).max(f(&most[2]));
        let late = |f: &dyn Fn(&Most) -> isize| most[3..].iter().map(f).max().expect("four pieces");
        println!("{:?}: the most in pieces 2 and 3, and in the {} after them:", how, most.len() - 3);
        if std::env::var_os("SERIES").is_some() {
            for k in [0, 1, 3, 6, 12] {
                println!("  series {}: {:?}", k, most.iter().map(|m| m.0.get(k).map_or(m.1, |t| t.1 as isize)).collect::<Vec<_>>());
            }
        }
        for k in 0..=TABLES {
            let f = move |m: &Most| m.0.get(k).map_or(m.1, |t| t.1 as isize);
            let (what, e, l) = (most[0].0.get(k).map_or("bytes held", |t| t.0), early(&f), late(&f));
            // (No two pieces have quite the same pilots at once, and vectors double. In `never` it is many times as much.)
            // (`back` gives its numbers in blocks, and a table is as long as its highest.)
            let block = if *how == How::Back && k < TABLES { sim::reused::BLOCK as isize } else { 0 };
            let grown = l > e + e / 20 + 2 + block;
            println!("  {}: {}, {}{}", what, e, l, if grown { " (more)" } else { "" });
            if grown && *how != How::Never {
                bad.push(format!("{:?}: {}", how, what));
            }
            if !grown && *how == How::Never && k == 0 {
                bad.push("Never: the names do not grow, so this shows nothing".into());
            }
        }
    }
    if !bad.is_empty() {
        return Err(format!("what grows with the room's age: {}", bad.join("; ")));
    }
    println!("PILOTS OK: {} different pilots, {} ticks, {} pieces of the log", different, n, pieces.len());
    Ok(())
}
