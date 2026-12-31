//! What a room's worker does for the display, natively, for a checker of memory (AddressSanitizer; bench/README.md, "Bridge"):
//!   bridge_told <bundle.json> <inputs.json> [<bundle.json> <inputs.json> ...]
//! A message a tick, its strings read as sim_wasm's `bridge_encode` reads them; every tenth tick all that nobody names is freed, and every
//! fiftieth the room goes back seven ticks and on again. In a build with debug assertions the encoder also sees whether a string lies where another did (`Interner`).

use bridge::Encoder;

fn main() {
    let files: Vec<String> = std::env::args().skip(1).collect();
    assert!(!files.is_empty() && files.len() % 2 == 0, "usage: see the head of told.rs");
    let read = |f: &str| std::fs::read_to_string(f).unwrap_or_else(|e| panic!("{f}: {e}"));
    for f in files.chunks(2) {
        let mut scene = sim::scene::load_bundle(&read(&f[0])).unwrap_or_else(|e| panic!("{}: {e}", f[0]));
        let mut log = sim::inputs::InputLog::from_json(&read(&f[1]), &mut scene.data).unwrap();
        let (mut e, mut told, mut bytes) = (Encoder::new(), 0, 0);
        let mut tell = |scene: &mut sim::scene::Scene, e: &mut Encoder| {
            e.encode(&mut scene.world, &scene.data);
            for &(p, l) in &e.fresh {
                // SAFETY: strings of the room's `Data` and the encoder's own, and nothing has changed since `encode`: this is what is checked.
                let s = unsafe { std::slice::from_raw_parts(p, l) }.to_vec();
                bytes += String::from_utf8(s).unwrap_or_else(|s| panic!("{}: the display is told {s:?}", f[0])).len();
                told += 1;
            }
            // (Of a tick that is played again no event is told again.)
            scene.world.outbox.after = scene.world.time.frame as u64;
        };
        scene.world.outbox.on = true;
        tell(&mut scene, &mut e);
        let play = |scene: &mut sim::scene::Scene, log: &sim::inputs::InputLog, t: usize| {
            log.apply(&mut scene.world, &scene.data, t).unwrap();
            sim::step_raw(&mut scene.world, &scene.data);
        };
        let ticks = log.frames.len();
        let mut back = None;
        for t in 0..ticks {
            if t % 50 == 42 {
                back = Some((t, scene.world.clone()));
            }
            play(&mut scene, &log, t);
            tell(&mut scene, &mut e);
            if t % 50 == 48 {
                let (from, was) = back.take().expect("at 42");
                scene.world.restore_from(&was.snapshot());
                scene.world.outbox.back_to(scene.world.time.frame as u64);
                (from..=t).for_each(|t| play(&mut scene, &log, t));
                tell(&mut scene, &mut e);
            } else if t % 50 < 42 && t % 10 == 9 {
                let now = scene.world.clone();
                sim::unused::free(&mut scene.data, &mut log, t + 1, &now, &now, &e.shown());
            }
        }
        println!("{}: {ticks} ticks, {told} strings of {bytes} bytes", f[0]);
    }
}
