//! Native figures of the bridge prototype, over the window
//! bench/bridge/measure.mjs uses (one presented frame per tick):
//!   bridge_bench <bundle.json> <inputs.json> [passes=20] [from=60] [to=540]
//! Prints one JSON line: mean us per frame of the step, of the encoder, of
//! copying the message out, and of the state hash.

use bridge::Encoder;
use std::hint::black_box;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |i: usize, d: usize| args.get(i).map_or(d, |s| s.parse().expect("a number"));
    let (passes, from, to) = (arg(3, 20), arg(4, 60), arg(5, 540));
    let mut scene = sim::scene::load_bundle(&std::fs::read_to_string(&args[1]).unwrap()).unwrap();
    sim::check_system_order(&scene.system_order).unwrap();
    let log = sim::inputs::InputLog::from_json(&std::fs::read_to_string(&args[2]).unwrap(), &mut scene.data).unwrap();
    let step = |scene: &mut sim::scene::Scene, t: usize| {
        sim::inputs::apply_inputs(&mut scene.world, &log.ships, &log.frames[t]);
        sim::step_raw(&mut scene.world, &scene.data);
    };
    for t in 0..from {
        step(&mut scene, t);
    }
    let start = scene.world.snapshot();
    let us = |t: Instant| t.elapsed().as_secs_f64() * 1e6;
    let (mut step_us, mut enc_us, mut copy_us, mut hash_us, mut full_us) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let (mut bytes, mut hashes) = (0, 0);
    let mut copy: Vec<u8> = Vec::new();
    for pass in 0..passes + 2 {
        if pass == 2 {
            (step_us, enc_us, copy_us, full_us, bytes) = (0.0, 0.0, 0.0, 0.0, 0);
        }
        scene.world.restore_from(&start);
        let mut enc = Encoder::new();
        scene.world.outbox.on = true;
        let t = Instant::now();
        enc.encode(&mut scene.world, &scene.data);
        full_us += us(t);
        for t in from..to {
            let t0 = Instant::now();
            step(&mut scene, t);
            let t1 = Instant::now();
            enc.encode(&mut scene.world, &scene.data);
            let t2 = Instant::now();
            copy.clear();
            let raw = |p: *const u8, n: usize| unsafe { std::slice::from_raw_parts(p, n) };
            copy.extend_from_slice(raw(enc.wire.nums.as_ptr().cast(), enc.wire.nums.len() * 8));
            copy.extend_from_slice(raw(enc.wire.ops.as_ptr().cast(), enc.wire.ops.len() * 4));
            copy.extend_from_slice(raw(enc.shots.as_ptr().cast(), enc.shots.len() * 4));
            black_box(&copy);
            copy_us += us(t2);
            enc_us += (t2 - t1).as_secs_f64() * 1e6;
            step_us += (t1 - t0).as_secs_f64() * 1e6;
            bytes += enc.bytes();
        }
    }
    scene.world.restore_from(&start);
    for t in from..to {
        step(&mut scene, t);
        if (t + 1 - from) % ((to - from) / 8) == 0 {
            let t0 = Instant::now();
            for _ in 0..20 { black_box(sim::digest::digest(black_box(&scene.world), &scene.data)); }
            hash_us += us(t0);
            hashes += 20;
        }
    }
    let n = (passes * (to - from)) as f64;
    println!("{}", serde_json::json!({ "step": step_us / n, "encode": enc_us / n, "copy": copy_us / n,
        "bytesPerFrame": bytes as f64 / n, "firstFrame": full_us / passes as f64, "hash": hash_us / hashes as f64 }));
}
