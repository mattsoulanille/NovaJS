//! Broken game data files never panic the parser, nor make it fill the memory:
//! the synthetic set with a few of its bytes changed or its end cut off is
//! parsed, or refused with an `Err`, and so are the hull templates of its
//! sprite sheets. (The records are `novaparse`'s; this crate sees both.)
//!
//! Every type's every field is a place to break: in one resource of the type,
//! each 16-bit word is set to each of `WORDS`. The files' own tables of offsets
//! and lengths are broken the same way. How the cases are run, and the
//! variables: `sim/tests/nopanic/mod.rs`.

#[path = "../../sim/tests/nopanic/mod.rs"]
mod nopanic;

use nopanic::{one, serve, var, var_or, Rng};
use novaparse::MemSource;
use std::sync::OnceLock;

/// What a word is set to; None: the file ends there.
const WORDS: [Option<u16>; 8] =
    [Some(0), Some(1), Some(0x7fff), Some(0x8000), Some(0xffff), Some(0x0404), Some(0x4000), None];
/// Words of one resource that are broken (a sprite sheet has thousands alike).
const PLACES: usize = 700;

type File = (String, Vec<u8>);

/// The data files, by their path from the root.
fn files() -> &'static Vec<File> {
    static FILES: OnceLock<Vec<File>> = OnceLock::new();
    FILES.get_or_init(|| {
        let root = var("NOPANIC_DATA").unwrap_or_else(||
            format!("{}/../../../packages/nova/test_fixtures/synthetic", env!("CARGO_MANIFEST_DIR")));
        let mut out = Vec::new();
        for dir in ["Nova Files", "Plug-ins"] {
            let mut names: Vec<_> = std::fs::read_dir(format!("{root}/{dir}")).unwrap().map(|e| e.unwrap().path()).collect();
            names.sort();
            for p in names.iter().filter(|p| p.is_file()) {
                out.push((format!("{dir}/{}", p.file_name().unwrap().to_str().unwrap()), std::fs::read(p).unwrap()));
            }
        }
        out.push(("Plug-ins/None/.keep".into(), Vec::new()));
        out
    })
}

fn parse(files: Vec<File>) -> Result<(), String> {
    let mut source = MemSource::new();
    files.into_iter().for_each(|(name, data)| source.add(&name, data));
    let loaded = novaparse::load_dir(&source, "", true)?;
    std::hint::black_box(novaparse::parse_all_with(&loaded, false).to_json().to_string());
    let ids: Vec<String> = loaded.space.rled.iter().map(|(id, _)| id.clone()).collect();
    for id in ids {
        if let Ok(sheet) = novaparse::sprite_sheet::hulls_for(&loaded.space, &[id]) {
            std::hint::black_box(sim::collision::HullData::from_sheets(&sheet));
        }
    }
    Ok(())
}

/// `a`: "<file> <byte> <hex word, or ->".
#[test]
#[ignore = "the child process of the others"]
fn child() {
    serve(|a, _| {
        let mut files = files().clone();
        if a != "good" {
            let [f, at, to] = a.split(' ').collect::<Vec<_>>()[..] else { panic!("case {a:?}") };
            let data = &mut files[f.parse::<usize>().unwrap()].1;
            let at: usize = at.parse().unwrap();
            match u16::from_str_radix(to, 16) {
                Ok(x) => data[at..at + 2].copy_from_slice(&x.to_be_bytes()),
                Err(_) => data.truncate(at),
            }
        }
        parse(files)
    });
}

/// (what, file, byte) of every place to break.
fn places(rng: &mut Rng) -> Vec<(String, usize, usize)> {
    let mut out = Vec::new();
    for (f, (name, bytes)) in files().iter().enumerate() {
        let Ok(map) = resource_fork::parse_resource_fork(bytes) else { continue };
        let mut told = vec![false; bytes.len()];
        for (kind, all) in &map.types {
            // (Slices of `bytes`.)
            let start = |d: &[u8]| d.as_ptr() as usize - bytes.as_ptr() as usize;
            all.iter().filter_map(|r| r.data).for_each(|d| told[start(d)..start(d) + d.len()].fill(true));
            let r = &all[rng.below(all.len())];
            let Some(d) = r.data else { continue };
            let words = d.len() / 2;
            for k in 0..words.min(PLACES) {
                let k = if words <= PLACES || k < PLACES / 2 { k } else { rng.below(words) };
                out.push((format!("{name}: {kind} {} +{}", r.id, 2 * k), f, start(d) + 2 * k));
            }
        }
        // What is no resource: the header, each one's length, the map.
        out.extend((0..bytes.len() - 1).step_by(2).filter(|&at| !told[at]).map(|at| (format!("{name}: at {at}"), f, at)));
    }
    out
}

#[test]
fn the_harness_survives_what_it_looks_for() {
    nopanic::survives();
}

#[test]
fn a_broken_file_is_refused_or_parsed() {
    let _one = one();
    let mut rng = Rng(var_or("NOPANIC_SEED", 1) as u64);
    let mut cases = vec![("good".to_string(), "good".to_string())];
    for (what, f, at) in places(&mut rng) {
        for w in WORDS {
            let to = w.map_or("-".into(), |w| format!("{w:04x}"));
            cases.push((format!("{what} {to}"), format!("{f} {at} {to}")));
        }
    }
    if let Some(only) = var("NOPANIC_ONLY") {
        cases.retain(|c| c.0.contains(&only));
    }
    if var("NOPANIC_CASES").as_deref() != Some("all") {
        let n = var_or("NOPANIC_CASES", 1500).min(cases.len());
        for i in 1..n {
            let j = i + rng.below(cases.len() - i);
            cases.swap(i, j);
        }
        cases.truncate(n);
    }
    let (names, lines): (Vec<_>, Vec<_>) = cases.into_iter().unzip();
    nopanic::check("file", names, 1000, |k| (lines[k].clone(), String::new()));
}
