//! The cases of the broken-data tests, each run where it can do no harm.
//!
//! Every case runs in a child process, one at a time, which may allocate
//! `NOPANIC_MB`: past that an allocation fails and that child alone dies. One
//! that does not end is killed. What runs is in `broken-*.txt` under
//! `CARGO_TARGET_TMPDIR`.
//!
//! | variable | default | |
//! |---|---|---|
//! | `NOPANIC_CASES` | | cases drawn per test, or `all` |
//! | `NOPANIC_SEED` | 1 | which ones |
//! | `NOPANIC_THREADS` | 4 | children at once |
//! | `NOPANIC_MB`, `NOPANIC_SECONDS` | 200, 30 | what a case may take |
//! | `NOPANIC_LOG` | | a file for every case and its end |
//! | `NOPANIC_ONLY` | | only cases whose name contains this |

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

pub fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

pub fn var_or(name: &str, or: usize) -> usize {
    var(name).map_or(or, |v| v.parse().unwrap_or_else(|_| panic!("{name}={v}")))
}

pub struct Rng(pub u64);

impl Rng {
    pub fn below(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % n as u64) as usize
    }
}

/// Counts what is allocated, and fails an allocation past `LIMIT`: the child
/// that made it aborts, alone.
struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static LIMIT: AtomicUsize = AtomicUsize::new(usize::MAX);

// SAFETY: `System`'s, or null.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        if LIVE.fetch_add(l.size(), Relaxed).saturating_add(l.size()) > LIMIT.load(Relaxed) {
            LIVE.fetch_sub(l.size(), Relaxed);
            return std::ptr::null_mut();
        }
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Relaxed);
        System.dealloc(p, l)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// Not cases: what the harness itself must survive.
fn planted(what: &str) {
    match what {
        "panic" => panic!("planted"),
        "hang" => loop {
            std::thread::sleep(Duration::from_secs(1));
        },
        "allocate" => {
            let mut all: Vec<Vec<u8>> = Vec::new();
            loop {
                all.push(vec![1; 1 << 20]);
            }
        }
        _ => {}
    }
}

thread_local! {
    static PANIC: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
}

/// The other process (an ignored test `child` calls this): reads two lines a
/// case, and answers with how `run` of them ends.
/// Each case has a thread of its own, since the engine's scratch is per thread.
pub fn serve(run: impl Fn(&str, &str) -> Result<(), String> + Copy + Send + std::panic::RefUnwindSafe + 'static) {
    if var("NOPANIC_CHILD").is_none() {
        return;
    }
    LIMIT.store(var_or("NOPANIC_MB", 200) << 20, Relaxed);
    std::panic::set_hook(Box::new(|info| {
        let what = info.payload().downcast_ref::<String>().map(|s| s.as_str())
            .or(info.payload().downcast_ref::<&str>().copied()).unwrap_or("?").to_string();
        let at = info.location().map_or(String::new(), |l| format!("{}:{}", l.file(), l.line()));
        PANIC.with(|p| *p.borrow_mut() = format!("{at}: {}", what.lines().next().unwrap_or("")));
    }));
    let mut lines = std::io::stdin().lines().map(|l| l.unwrap());
    while let (Some(bundle), Some(inputs)) = (lines.next(), lines.next()) {
        let end = std::thread::spawn(move || {
            let r = std::panic::catch_unwind(|| match bundle.strip_prefix("plant:") {
                Some(what) => { planted(what); Ok(()) }
                None => run(&bundle, &inputs),
            });
            match r {
                Ok(Ok(())) => "ran".to_string(),
                Ok(Err(e)) if e.is_empty() => "bad refused without a word".to_string(),
                Ok(Err(e)) => format!("refused {}", e.replace('\n', " ")),
                Err(_) => format!("bad {}", PANIC.with(|p| p.take())),
            }
        }).join().unwrap();
        println!("\n@@{end}");
    }
}

pub struct Child {
    process: std::process::Child,
    /// Its answers, read by a thread so that waiting for one can end.
    answers: mpsc::Receiver<String>,
}

impl Child {
    pub fn new() -> Child {
        let mut process = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child", "--ignored", "--nocapture", "--test-threads=1"]).env("NOPANIC_CHILD", "1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let (tx, answers) = mpsc::channel();
        let out = BufReader::new(process.stdout.take().unwrap());
        std::thread::spawn(move || for l in out.lines().map_while(Result::ok) {
            if let Some(a) = l.strip_prefix("@@") {
                if tx.send(a.to_string()).is_err() {
                    return;
                }
            }
        });
        Child { process, answers }
    }

    fn try_case(&mut self, a: &str, b: &str, seconds: usize) -> Result<String, String> {
        let stdin = self.process.stdin.as_mut().unwrap();
        let sent = writeln!(stdin, "{a}\n{b}").and_then(|_| stdin.flush());
        match sent.map(|_| self.answers.recv_timeout(Duration::from_secs(seconds as u64))) {
            Ok(Ok(end)) => Ok(end),
            Ok(Err(mpsc::RecvTimeoutError::Timeout)) => Err(format!("does not end in {seconds} s")),
            _ => {
                let mut said = String::new();
                let _ = self.process.stderr.take().unwrap().read_to_string(&mut said);
                Err(format!("its process died: {}", said.lines().find(|l| !l.is_empty()).unwrap_or("without a word")))
            }
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

/// `child`'s answer ("ran", "refused <why>", "bad <what>"); a child that dies
/// or hangs is replaced.
pub fn try_in(child: &mut Child, a: &str, b: &str, seconds: usize) -> String {
    child.try_case(a, b, seconds).unwrap_or_else(|e| {
        *child = Child::new();
        format!("bad {e}")
    })
}

/// Runs the cases `names`, `make` giving each one's two lines, and fails if one
/// is bad, or fewer than one in `share` are refused, or run. `tag`: for the files
/// that say what runs.
pub fn check(tag: &str, names: Vec<String>, share: usize, make: impl Fn(usize) -> (String, String) + Sync) {
    let total = names.len();
    let queue = Mutex::new(0..total);
    let (tx, rx) = mpsc::channel();
    let (mut refused, mut ran) = (0, 0);
    let mut bad: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut log = var("NOPANIC_LOG").map(|p| std::io::BufWriter::new(std::fs::File::create(p).unwrap()));
    std::thread::scope(|s| {
        for k in 0..var_or("NOPANIC_THREADS", 4) {
            let (names, queue, make, tx) = (&names, &queue, &make, tx.clone());
            s.spawn(move || {
                // What runs, for whoever finds the process gone.
                let running = format!("{}/broken-{}-{k}.txt", env!("CARGO_TARGET_TMPDIR"), tag);
                let mut child = Child::new();
                loop {
                    let Some(c) = queue.lock().unwrap().next() else { break };
                    std::fs::write(&running, &names[c]).unwrap();
                    let (a, b) = make(c);
                    let end = try_in(&mut child, &a, &b, var_or("NOPANIC_SECONDS", 30));
                    tx.send((names[c].clone(), end)).unwrap();
                }
                let _ = std::fs::remove_file(&running);
            });
        }
        drop(tx);
        for (name, end) in rx {
            if let Some(l) = &mut log {
                writeln!(l, "{name}\t{end}").unwrap();
            }
            match end.strip_prefix("bad ") {
                Some(e) => bad.entry(e.to_string()).or_default().push(name),
                None if end == "ran" => ran += 1,
                None => refused += 1,
            }
        }
    });
    println!("{tag}: {total} cases: {refused} refused, {ran} ran, {} bad", bad.values().map(|b| b.len()).sum::<usize>());
    let mut by: Vec<_> = bad.iter().collect();
    by.sort_by_key(|(_, names)| std::cmp::Reverse(names.len()));
    for (what, names) in &by {
        println!("{:5}  {what}\n       {}", names.len(), names.iter().take(3).cloned().collect::<Vec<_>>().join("\n       "));
    }
    assert!(bad.is_empty(), "{} ways to break the engine", bad.len());
    // The breaking itself works, and does not only break the first check.
    assert!(var("NOPANIC_ONLY").is_some() || (refused * share > total && ran * share > total), "{refused} refused, {ran} ran");
}

/// A case that panics, hangs or allocates without end is reported, dies with
/// its process at the latest, and does not stop the next.
pub fn survives() {
    let _one = one();
    let mut child = Child::new();
    for (plant, says) in [("panic", "planted"), ("hang", "does not end"), ("allocate", "memory allocation of")] {
        let end = try_in(&mut child, &format!("plant:{plant}"), "", 5);
        assert!(end.starts_with("bad ") && end.contains(says), "{plant}: {end}");
        assert_eq!(try_in(&mut child, "plant:nothing", "", 5), "ran");
    }
}

/// One at a time: they share the panic hook.
static ONE: Mutex<()> = Mutex::new(());

pub fn one() -> std::sync::MutexGuard<'static, ()> {
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}
