//! Native benchmark of the Rust slice: the same protocol as
//! rust/bench/protocol.mjs (keep the two in sync), single-threaded, no JS
//! boundary (inputs are applied from the parsed log; no display readout).
//!
//!   bench_native <bundle.json> <inputs.json> <out.json> [--trace t.jsonl]
//!                [--params '{"budgetMs":300}'] [--label L] [--scene scene.json]

use serde_json::{json, Value};
use sim::inputs::InputLog;
use sim::scene::Scene;

use std::time::Instant;

const SLOT_GENESIS: usize = 0;
const SLOT_SCRATCH: usize = 15;
const SLOT_PARTNER: usize = 16;
const RING_BASE: usize = 40;
const RING_SIZE: usize = 360; // = ROLLBACK_HISTORY_CAPACITY, as protocol.mjs

struct Params {
    ks: Vec<usize>,
    points: usize,
    first_point: usize,
    target_batch_ms: f64,
    min_samples: usize,
    max_samples: usize,
    budget_ms: f64,
    warmup_ms: f64,
    global_warmup_ms: f64,
    single_rep_ms: f64,
    /// Quick check only (not in protocol.mjs): each snapshot sample first
    /// restores the next rollback point, so the figure averages all points
    /// instead of whichever one the time-based warm-up left the cursor at.
    cycle_snapshot: bool,
}

impl Params {
    fn from(v: &Value) -> Params {
        let f = |k: &str, d: f64| v.get(k).and_then(|x| x.as_f64()).unwrap_or(d);
        Params {
            ks: v.get("ks").and_then(|x| x.as_array()).map(|a| a.iter().map(|x| x.as_u64().unwrap() as usize).collect())
                .unwrap_or(vec![1, 8, 30, 60]),
            points: f("points", 8.0) as usize,
            first_point: f("firstPoint", 60.0) as usize,
            target_batch_ms: f("targetBatchMs", 2.0),
            min_samples: f("minSamples", 40.0) as usize,
            max_samples: f("maxSamples", 2000.0) as usize,
            budget_ms: f("budgetMs", 1500.0),
            warmup_ms: f("warmupMs", 300.0),
            global_warmup_ms: f("globalWarmupMs", 1500.0),
            single_rep_ms: f("singleRepMs", 0.1),
            cycle_snapshot: v.get("cycleSnapshot").and_then(|x| x.as_bool()).unwrap_or(false),
        }
    }
}

struct Engine {
    scene: Scene,
    log: InputLog,
    slots: Vec<Option<sim::snapshot::Snapshot>>,
    ri: usize,
}

impl Engine {
    fn snapshot(&mut self, s: usize) {
        match &mut self.slots[s] {
            Some(w) => self.scene.world.snapshot_into(w),
            None => self.slots[s] = Some(self.scene.world.snapshot()),
        }
    }
    fn restore(&mut self, s: usize) {
        let snap = self.slots[s].as_ref().expect("empty slot");
        self.scene.world.restore_from(snap);
    }
    #[inline(never)]
    fn apply(&mut self, t: usize) {
        self.log.apply(&mut self.scene.world, &self.scene.data, t).expect("the tick's inputs");
    }
    #[inline(never)]
    fn step(&mut self) {
        sim::step_raw(&mut self.scene.world, &self.scene.data);
    }
    fn ring_snapshot(&mut self) {
        let s = RING_BASE + self.ri;
        self.ri = (self.ri + 1) % RING_SIZE;
        self.snapshot(s);
    }
    fn trace(&self, tick: usize) -> String {
        sim::trace::trace_line(&self.scene.world, &self.scene.data, tick as u64)
    }
}

fn point_ticks(n: usize, p: &Params) -> Vec<usize> {
    let kmax = *p.ks.iter().max().unwrap();
    let last = n - kmax - 1;
    assert!(last > p.first_point, "scene too short");
    (0..p.points).map(|i| {
        let v = p.first_point as f64 + (last - p.first_point) as f64 * i as f64 / (p.points.max(2) - 1) as f64;
        // JS Math.round for positive values
        (v + 0.5).floor() as usize
    }).collect()
}

fn stats(samples: &mut [f64]) -> Value {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = samples.len();
    let q = |p: f64| samples[((p * (n - 1) as f64 + 0.5).floor() as usize).min(n - 1)];
    let mean = samples.iter().sum::<f64>() / n as f64;
    json!({"n": n, "median": q(0.5), "p95": q(0.95), "p99": q(0.99), "mean": mean, "min": samples[0], "max": samples[n - 1]})
}

/// protocol.mjs `fillRing`.
fn fill_ring(e: &mut Engine, points: &[usize], ks: &[usize]) {
    assert!(ks.iter().all(|k| RING_SIZE % k == 0), "a ring of {RING_SIZE} slots is not filled by rollbacks of {ks:?} ticks: take depths that go into it");
    for (i, &p) in points.iter().enumerate() {
        e.restore(1 + i);
        for j in 0..*ks.iter().max().unwrap() {
            e.apply(p + j);
            e.step();
            for s in (0..RING_SIZE).filter(|s| ks.iter().any(|k| s % k == j)) {
                e.snapshot(RING_BASE + s);
            }
        }
    }
}

enum Kind { Step, Snapshot, Apply, Restore(usize), Resim(usize, bool) }

struct Def { name: String, unit: &'static str, kind: Kind, check: bool }

struct State { cursor: usize, step_t: usize, apply_t: usize, flip: bool }

/// One rep; returns the tick a resim rep ended on.
fn rep(e: &mut Engine, d: &Def, st: &mut State, points: &[usize], n: usize) -> usize {
    let np = points.len();
    match d.kind {
        Kind::Step => {
            if st.step_t >= n { e.restore(1); st.step_t = points[0]; } // warm-up only
            e.apply(st.step_t);
            e.step();
            st.step_t += 1;
            0
        }
        Kind::Snapshot => { e.snapshot(SLOT_SCRATCH); 0 }
        Kind::Apply => {
            e.apply(st.apply_t);
            st.apply_t = if st.apply_t + 1 < n { st.apply_t + 1 } else { points[0] };
            0
        }
        Kind::Restore(j) => {
            e.restore(if st.flip { SLOT_PARTNER + j } else { 1 });
            st.flip = !st.flip;
            0
        }
        Kind::Resim(k, with_snapshots) => {
            let i = st.cursor;
            let _ = np;
            e.restore(1 + i);
            let p = points[i];
            for t in p..p + k {
                e.apply(t);
                e.step();
                if with_snapshots { e.ring_snapshot(); }
            }
            p + k
        }
    }
}

/// Untimed, before each sample of `reps` reps (protocol.mjs `sample`): resim
/// picks the next point and primes the world to point + K on the same
/// timeline; step restarts at point 1 if the sample would run off the end.
fn sample(e: &mut Engine, d: &Def, st: &mut State, points: &[usize], n: usize, reps: usize, cycle: bool) {
    match d.kind {
        Kind::Snapshot if cycle => {
            st.cursor = (st.cursor + 1) % points.len();
            e.restore(1 + st.cursor);
        }
        Kind::Resim(k, _) => {
            st.cursor = (st.cursor + 1) % points.len();
            e.restore(1 + st.cursor);
            let p = points[st.cursor];
            for t in p..p + k { e.apply(t); e.step(); }
        }
        Kind::Step => if st.step_t + reps > n { e.restore(1); st.step_t = points[0]; },
        _ => {}
    }
}

fn before(e: &mut Engine, d: &Def, st: &mut State, np: usize) {
    match d.kind {
        Kind::Snapshot => { st.cursor = (st.cursor + 1) % np; e.restore(1 + st.cursor); }
        Kind::Apply => e.restore(1),
        _ => {}
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let opt = |n: &str| args.iter().position(|a| a == n).map(|i| args[i + 1].clone());
    let mut scene = sim::scene::load_bundle(&std::fs::read_to_string(&args[1]).unwrap()).unwrap();
    sim::check_system_order(&scene.system_order).unwrap();
    let log = InputLog::from_json(&std::fs::read_to_string(&args[2]).unwrap(), &mut scene.data).unwrap();
    let params_v: Value = serde_json::from_str(&opt("--params").unwrap_or("{}".into())).unwrap();
    let p = Params::from(&params_v);
    let n = log.frames.len();
    let mut e = Engine { scene, log, slots: (0..RING_BASE + RING_SIZE).map(|_| None).collect(), ri: 0 };
    e.snapshot(SLOT_GENESIS);

    if let Some(path) = opt("--trace") {
        use std::io::Write;
        let mut out = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
        e.restore(SLOT_GENESIS);
        writeln!(out, "{}", e.trace(0)).unwrap();
        for t in 0..n {
            e.apply(t);
            e.step();
            writeln!(out, "{}", e.trace(t + 1)).unwrap();
        }
    }

    let points = point_ticks(n, &p);
    let np = points.len();
    let mut reference = std::collections::BTreeMap::new();
    e.restore(SLOT_GENESIS);
    for t in 0..n {
        e.apply(t);
        e.step();
        let tick = t + 1;
        if let Some(pi) = points.iter().position(|&x| x == tick) { e.snapshot(1 + pi); }
        if tick > points[0] {
            if let Some(ki) = p.ks.iter().position(|&k| k == tick - points[0]) { e.snapshot(SLOT_PARTNER + ki); }
        }
        if points.iter().any(|&pt| p.ks.iter().any(|&k| pt + k == tick)) {
            reference.insert(tick, e.trace(tick));
        }
        if let Some(f) = e.scene.world.fault.take() { panic!("a tick was void: {f}"); }
    }

    fill_ring(&mut e, &points, &p.ks);

    let mut defs = vec![
        Def { name: "step".into(), unit: "tick", kind: Kind::Step, check: false },
        Def { name: "snapshot".into(), unit: "snapshot", kind: Kind::Snapshot, check: false },
        Def { name: "apply".into(), unit: "tick (inputs only)", kind: Kind::Apply, check: false },
    ];
    for (j, &k) in p.ks.iter().enumerate() {
        defs.push(Def { name: format!("restore_k{}", k), unit: "restore", kind: Kind::Restore(j), check: false });
    }
    for &k in &p.ks {
        defs.push(Def { name: format!("resim_k{}", k), unit: "rollback", kind: Kind::Resim(k, false), check: true });
        defs.push(Def { name: format!("rollback_k{}", k), unit: "rollback", kind: Kind::Resim(k, true), check: true });
    }

    // `--only a,b,c`: run just these measurements (rust/bench/quick_native.sh).
    if let Some(only) = opt("--only") {
        let keep: Vec<&str> = only.split(',').collect();
        defs.retain(|d| keep.contains(&d.name.as_str()));
    }

    let mut st = State { cursor: 0, step_t: n, apply_t: points[0], flip: false };
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.0;
    let g0 = Instant::now();
    let mut passes = 0;
    while ms(g0) < p.global_warmup_ms {
        for d in &defs {
            before(&mut e, d, &mut st, np);
            sample(&mut e, d, &mut st, &points, n, 4, p.cycle_snapshot);
            for _ in 0..4 { rep(&mut e, d, &mut st, &points, n); }
        }
        passes += 1;
    }

    let mut out = serde_json::Map::new();
    for d in &defs {
        e.ri = 0;
        before(&mut e, d, &mut st, np);
        sample(&mut e, d, &mut st, &points, n, usize::MAX / 2, p.cycle_snapshot);
        let w0 = Instant::now();
        let mut reps = 0usize;
        while ms(w0) < p.warmup_ms || reps < 3 { rep(&mut e, d, &mut st, &points, n); reps += 1; }
        let per_rep = ms(w0) / reps as f64;
        let batch = ((p.target_batch_ms / per_rep.max(1e-6)).ceil() as usize).max(1);
        let single = per_rep >= p.single_rep_ms;
        let mut samples = Vec::new();
        let t_start = Instant::now();
        let mut last = 0;
        let (mut timed_us, mut timed_reps) = (0.0f64, 0usize);
        while samples.len() < p.min_samples || (samples.len() < p.max_samples && ms(t_start) < p.budget_ms) {
            sample(&mut e, d, &mut st, &points, n, batch, p.cycle_snapshot);
            if single {
                for _ in 0..batch {
                    let t0 = Instant::now();
                    last = std::hint::black_box(rep(&mut e, d, &mut st, &points, n));
                    let us = t0.elapsed().as_secs_f64() * 1e6;
                    samples.push(us);
                    timed_us += us;
                }
            } else {
                let t0 = Instant::now();
                for _ in 0..batch { last = std::hint::black_box(rep(&mut e, d, &mut st, &points, n)); }
                let us = t0.elapsed().as_secs_f64() * 1e6;
                samples.push(us / batch as f64);
                timed_us += us;
            }
            timed_reps += batch;
        }
        let elapsed = ms(t_start);
        let mut m = stats(&mut samples);
        let mo = m.as_object_mut().unwrap();
        mo.insert("unit".into(), json!(d.unit));
        mo.insert("batch".into(), json!(batch));
        mo.insert("single".into(), json!(single));
        mo.insert("mean".into(), json!(timed_us / timed_reps as f64));
        mo.insert("elapsedMs".into(), json!(elapsed));
        if d.check {
            let ok = reference.get(&last).map(|r| *r == e.trace(last)).unwrap_or(false);
            mo.insert("check".into(), json!(if ok { "ok".to_string() } else { format!("MISMATCH at tick {}", last) }));
        }
        out.insert(d.name.clone(), m);
    }

    let label = opt("--label").unwrap_or("native".into());
    let scene_v: Value = opt("--scene").map(|f| serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap())
        .unwrap_or(Value::Null);
    let result = json!({
        "engine": "native", "label": label, "host": "native",
        "scene": scene_v["name"], "ships": scene_v["ships"].as_array().map(|a| a.len()
            + scene_v["npcs"].as_array().map_or(0, |n| n.len())), "slice": scene_v["slice"],
        "target": format!("{}-{}", std::env::consts::ARCH, std::env::consts::OS),
        "ticks": n, "timerResolutionMs": 0.0,
        "meta": {"points": points, "params": params_v, "warmupPasses": passes},
        "measurements": out,
    });
    std::fs::write(&args[3], serde_json::to_string_pretty(&result).unwrap()).unwrap();
    let m = &result["measurements"];
    let k = if p.ks.contains(&8) { 8 } else { p.ks[0] };
    let med = |n: &str| m[n]["median"].as_f64().unwrap_or(f64::NAN);
    println!("{} : step {:.3}us resim_k{k} {:.2}us rollback_k{k} {:.2}us", label,
        med("step"), med(&format!("resim_k{k}")), med(&format!("rollback_k{k}")));
}
