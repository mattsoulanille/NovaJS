// `sim::scene::load_bundle` timed: load_cost.sh copies this into crates/sim/examples/
// of each tree it compares.   load_cost <loads> <bundle.json>...
// Prints, per bundle: name, first load, median of the loads after it (ms).
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let loads: usize = args[0].parse().unwrap();
    for file in &args[1..] {
        let text = std::fs::read_to_string(file).unwrap();
        let mut ms: Vec<f64> = (0..=loads).map(|_| {
            let t = std::time::Instant::now();
            let scene = sim::scene::load_bundle(&text).unwrap();
            let ms = t.elapsed().as_secs_f64() * 1e3;
            drop(scene);
            ms
        }).collect();
        let first = ms.remove(0);
        ms.sort_by(f64::total_cmp);
        println!("{file}\t{first}\t{}", ms[loads / 2]);
    }
}
