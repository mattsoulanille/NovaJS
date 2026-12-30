//! `nova_sim parse`: the Rust novaparse port over a Nova_Data-shaped root.

use std::time::Instant;

pub fn parse_cmd(args: &[String]) -> Result<(), String> {
    let root = args
        .first()
        .ok_or("usage: nova_sim parse <root> <out.json> [--no-plugins] [--no-sprite-sheets] [--verbose] [--bench N] [--hull-bench N]")?;
    let out = args.get(1).ok_or("missing <out.json>")?;
    let plugins = !args.iter().any(|a| a == "--no-plugins");
    novaparse::set_verbose(args.iter().any(|a| a == "--verbose"));
    let sheets = !args.iter().any(|a| a == "--no-sprite-sheets");
    let count = |flag: &str| -> Result<usize, String> {
        Ok(args
            .iter()
            .position(|a| a == flag)
            .and_then(|i| args.get(i + 1))
            .map(|n| n.parse().map_err(|_| format!("bad {}", flag)))
            .transpose()?
            .unwrap_or(0))
    };
    let bench = count("--bench")?;
    let hull_bench = count("--hull-bench")?;
    let source = novaparse::FsSource;
    let data = novaparse::parse_dir_with(&source, root, plugins, sheets)?;
    std::fs::write(out, data.to_json().to_string()).map_err(|e| e.to_string())?;
    if bench > 0 {
        // Load + parse every record, from the files, `bench` times (warm:
        // the first run above already filled the OS file cache).
        let mut ms = Vec::new();
        for _ in 0..bench {
            let t = Instant::now();
            let d = novaparse::parse_dir_with(&source, root, plugins, sheets)?;
            std::hint::black_box(&d);
            ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        println!("{{\"runs_ms\":{:?},\"median_ms\":{}}}", ms, ms[ms.len() / 2]);
    }
    if hull_bench > 0 {
        // SpriteSheet hull generation alone (decode, overlay map, trace,
        // decompose) for every rlëD, on an id space loaded once.
        let loaded = novaparse::load_dir(&source, root, plugins)?;
        let mut ms = Vec::new();
        let mut sheets = 0;
        for _ in 0..hull_bench {
            let t = Instant::now();
            let s = novaparse::sprite_sheet::parse_sprite_sheets(&loaded.space);
            sheets = s.len();
            std::hint::black_box(&s);
            ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let overlays = novaparse::sprite_sheet::make_hull_overlay_map(&loaded.space).len();
        println!(
            "{{\"hull_runs_ms\":{:?},\"hull_median_ms\":{},\"sheets\":{},\"overlays\":{}}}",
            ms,
            ms[ms.len() / 2],
            sheets,
            overlays
        );
    }
    Ok(())
}
