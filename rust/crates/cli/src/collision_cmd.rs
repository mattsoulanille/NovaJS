//! `nova_sim collision <cases.json> <out.txt>`: the Rust side of
//! rust/ts_harness/collision_diff.mjs. One output line per case, in the
//! exact format the harness builds from the TS calls.

use serde_json::Value;
use sim::collision::hull::PoseBuf;
use sim::collision::narrow::collides;
use sim::collision::swept::{swept_hull_time, SweptBuf};
use sim::collision::*;
use sim::components::{MovementPhysics, MovementState, MovementType};
use sim::math::{Angle, Position, Vec2};
use std::fs;

fn h(v: &Value) -> f64 {
    f64::from_bits(u64::from_str_radix(v.as_str().expect("hex number"), 16).expect("hex"))
}

fn hx(x: f64) -> String {
    format!("{:016x}", x.to_bits())
}

pub fn run(input: &str, output: &str) -> Result<(), String> {
    let text = fs::read_to_string(input).map_err(|e| e.to_string())?;
    let file: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let hulls = HullData::from_json(&file["sheets"])?;
    let anims: Vec<AnimFrames> = file["anims"].as_array().ok_or("anims")?
        .iter().map(AnimFrames::from_json).collect::<Result<_, _>>()?;
    let mut custom: Vec<String> = Vec::new();
    let mut scratch: CollisionScratch<u32> = CollisionScratch::default();
    let mut pairs = Vec::new();
    let mut emits = Vec::new();
    let mut poses = PoseBuf::default();
    let mut swept = SweptBuf::default();
    let mut out = String::new();

    for case in file["cases"].as_array().ok_or("cases")? {
        let dt = h(&case["dt"]);
        // Colliders: hull posed by poseHullFromMovement, plus motion.
        let mut hull_of = Vec::new();
        let mut motion_of = Vec::new();
        for c in case["col"].as_array().unwrap() {
            let mut hull = match (c["h"].as_str(), c["p"].as_array()) {
                (Some(id), _) => Hull::sheet(hulls.template_index(id).ok_or("unknown sheet")?),
                // --polygons: [kind, a, b] (beam width/length, square reach).
                (None, Some(p)) if p[0] == "beam" => Hull::beam(h(&p[1]), h(&p[2])),
                (None, Some(p)) if p[0] == "sq" => Hull::square(h(&p[1])),
                (None, Some(p)) => return Err(format!("unknown polygon hull {:?}", p[0])),
                (None, None) => Hull::circle(h(&c["r"])),
            };
            let movement = MovementState::new(
                // Already-wrapped coordinates from a TS Position: no re-wrap.
                Position { v: Vec2::new(h(&c["x"]), h(&c["y"])) },
                Vec2::new(h(&c["vx"]), h(&c["vy"])),
                Angle { angle: h(&c["rot"]) },
                h(&c["turn"]),
                false,
                0.0,
                sim::components::TurnTo::Absent,
                None,
                None,
            );
            let a = c["a"].as_i64().unwrap();
            pose_hull_from_movement(&mut hull, &movement, if a >= 0 { Some(anims[a as usize]) } else { None });
            let physics = match c["ph"].as_i64().unwrap() {
                -1 => None,
                mt => Some(MovementPhysics {
                    max_velocity: 0.0, turn_rate: 0.0, acceleration: 0.0,
                    movement_type: match mt { 0 => MovementType::Inertial, 1 => MovementType::Inertialess, _ => MovementType::Stationary },
                }),
            };
            let mv = if c["mv"].as_bool().unwrap() { Some(movement) } else { None };
            hull_of.push(hull);
            motion_of.push(Motion::of(mv.as_ref(), physics.as_ref()));
        }
        let mut names: Vec<String> = Vec::new();
        let mut id_of = |s: &str| -> u32 {
            match names.iter().position(|n| n == s) {
                Some(i) => i as u32,
                None => { names.push(s.to_string()); (names.len() - 1) as u32 }
            }
        };
        let types = |v: &Value, custom: &mut Vec<String>| -> TypeSet {
            let names: Vec<&str> = v.as_array().unwrap().iter().map(|t| t.as_str().unwrap()).collect();
            TypeSet::from_names(&names, custom)
        };
        let opt_vec = |x: &Value, y: &Value| if x.is_null() { None } else { Some(Vec2::new(h(x), h(y))) };
        let mut hit_in = Vec::new();
        let mut hit_rows = Vec::new();
        let mut hit_col = Vec::new();
        for e in case["hit"].as_array().unwrap() {
            let i = e[0].as_u64().unwrap() as usize;
            let id = id_of(e[1].as_str().unwrap());
            let vuln = types(&e[2], &mut custom);
            hit_in.push(HitboxCollider { hull: hull_of[i], id, vulnerable_to: vuln, displacement: opt_vec(&e[3], &e[4]) });
            hit_rows.push(HitboxRow { hull: hull_of[i], id, vulnerable_to: vuln, motion: motion_of[i] });
            hit_col.push(i);
        }
        let mut hurt_in = Vec::new();
        let mut hurt_rows = Vec::new();
        let mut hurt_col = Vec::new();
        for e in case["hurt"].as_array().unwrap() {
            let i = e[0].as_u64().unwrap() as usize;
            let id = id_of(e[1].as_str().unwrap());
            let hitter = types(&e[2], &mut custom);
            hurt_in.push(HurtboxCollider { hull: hull_of[i], id, hit_types: hitter, sweep: opt_vec(&e[3], &e[4]) });
            hurt_rows.push(HurtboxRow { hull: hull_of[i], id, hit_types: hitter,
                projectile: e[5].as_bool().unwrap(), motion: motion_of[i] });
            hurt_col.push(i);
        }
        let cmp = |a: u32, b: u32| names[a as usize].as_bytes().cmp(names[b as usize].as_bytes());

        scratch.find_collisions(&hulls, &hit_in, &hurt_in, &cmp, &mut pairs);
        let f: Vec<String> = pairs.iter().map(|p| {
            let mut s = format!("{}>{}", names[p.initiator as usize], names[p.receiver as usize]);
            if let Some(i) = p.impact { s += &format!("@{},{}", hx(i.x), hx(i.y)); }
            s
        }).collect();
        scratch.collision_system(&hulls, &hit_rows, &hurt_rows, dt, &cmp, &mut emits);
        let s: Vec<String> = emits.iter().map(|e| {
            let mut s = format!("{}<{},{}", names[e.target as usize], names[e.other as usize],
                if e.initiator { "i" } else { "r" });
            if let Some(i) = e.impact { s += &format!("@{},{}", hx(i.x), hx(i.y)); }
            s
        }).collect();
        let mut n: Vec<String> = Vec::new();
        for e in case["nar"].as_array().unwrap() {
            let a = &hull_of[hurt_col[e[0].as_u64().unwrap() as usize]];
            let b = &hull_of[hit_col[e[1].as_u64().unwrap() as usize]];
            poses.clear();
            let pa = poses.pose(a, &hulls);
            let pb = poses.pose(b, &hulls);
            let c1 = collides(&mut poses, &pa, &pb);
            let c2 = collides(&mut poses, &pb, &pa);
            if e[2].is_null() {
                // A polygon hurtbox (--polygons): collides only.
                n.push(format!("{}{}", if c1 { 'c' } else { '-' }, if c2 { 'c' } else { '-' }));
                continue;
            }
            let t = swept_hull_time(&poses, &mut swept, &pa, &pb, h(&e[2]), h(&e[3]));
            n.push(format!("{}{}{}", if c1 { 'c' } else { '-' }, if c2 { 'c' } else { '-' },
                match t { Some(t) => hx(t), None => "u".to_string() }));
        }
        out.push_str(&format!("F:{}|S:{}|N:{}\n", f.join(";"), s.join(";"), n.join(";")));
    }
    fs::write(output, out).map_err(|e| e.to_string())
}
