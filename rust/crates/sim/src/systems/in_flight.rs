//! Shots, beams and blasts that are there already when somebody joins (DESIGN_BASELINE.md 2.3, step 6). Whoever fires one makes it
//! elsewhere (weapons.rs, beams.rs, combat.rs), of the same two halves: what the data says of it (`shot_of`, `beam_of`), and what the
//! firer does, which is what is read here.
//!
//! A server leaves out what a joiner derives (core/entity_factory.ts `deriveEntityComponents`; snapshot_policies.ts `setWireDerived`),
//! and so does this. A part that is sent all the same must be what the data says: `held`, which `known::check` asks.
//!
//! One that came in the last tick lacks its fire time, and a shot its picture with it: the next step gives them (providers.rs).

use crate::collision::{Hull, TypeSet};
use crate::components::*;
use crate::data::{Damage, Data, WeaponType};
use crate::digest::View;
use crate::groups::{BeamState, ExitPointData, Group, ProjectileExtra, SubCounts};
use crate::scene::{genesis_uuid, num};
use crate::systems::{beams, combat, missions, weapons};
use crate::world::{IdKind, Uuid, UuidKind, World};
use serde_json::{json, Value};

/// The kinds that are none of a ship's and none of the room's own, by the component that only they have, with what else each can have:
/// what it is sent with, and what is derived.
const KINDS: [(&str, &str, &[&str]); 3] = [
    ("ProjectileData", "shot", &["MovementState", "ProjectileFireTime", "Owner", "Source", "FiringGroup", "TargetComponent", "JamDecisionComponent", "ShotFamilyBudget",
        "SubCount", "Shield", "Armor", "TractorShot",
        "Projectile", "MovementPhysics", "GuidanceComponent", "ProxFuseComponent", "CollisionHitter", "CollisionVulnurability", "VulnerableToPD", "AnimationComponent",
        "HitboxHullComponent", "HurtboxHullComponent", "ProjectileBlastHull"]),
    ("BeamData", "beam", &["BeamState", "MovementState", "ProjectileFireTime", "Owner", "Source", "FiringGroup", "TargetComponent", "ShotFamilyBudget",
        "SubCount", "TractorShot", "CollisionHitter", "HurtboxHullComponent"]),
    ("BlastComponent", "blast", &["BlastRadiusComponent", "ShipExplosion", "BlastIgnoreComponent", "BlastDone", "CollisionHitter", "MovementState", "ProjectileFireTime",
        "Source", "FiringGroup", "TractorShot", "HurtboxHullComponent"]),
];

fn kind_of(comps: &Value) -> Option<&'static (&'static str, &'static str, &'static [&'static str])> {
    KINDS.iter().find(|k| comps.get(k.0).is_some())
}

/// The uuids that `comps`, one of these, says and a ship does not or elsewhere (scene.rs `uuids_said`).
pub(crate) fn uuids_said<'a>(comps: &'a Value, all: &mut Vec<&'a str>) {
    if kind_of(comps).is_some() {
        let ignored = comps["BlastIgnoreComponent"].as_array().into_iter().flatten();
        all.extend([&comps["Owner"]["owner"], &comps["Source"], &comps["BeamState"]["targetHit"]].into_iter().chain(ignored).filter_map(Value::as_str));
    }
}

/// One of them, `ent` {name, components}, put in `w` as `uuid`. `dump`: as TS's joiner has it, with all that is derived; what it is without
/// there it is without here, so that the two rooms can be compared (`nova_sim same-room`).
pub(crate) fn load(w: &mut World, data: &mut Data, uuid: Uuid, id: &str, ent: &Value, dump: bool) -> Result<(), String> {
    let comps = &ent["components"];
    let bad = |what: String| format!("unsupported: entity {id} {what}");
    let Some((of, kind, can)) = kind_of(comps) else { return Err(bad("is no ship, and neither a shot, a beam nor a blast".into())) };
    if let Some(k) = comps.as_object().into_iter().flat_map(|c| c.keys()).find(|k| k != of && !can.contains(&k.as_str()) && *k != missions::OFFER_SPENT) {
        return Err(bad(format!("has {k}, which no {kind} has")));
    }
    let has = |k: &str| comps.get(k).is_some();
    if !has("MovementState") {
        return Err(bad(format!("is a {kind} without MovementState")));
    }
    let called = ent["name"].as_str().unwrap_or("");
    let (mut x, mut minted) = (ProjectileExtra::EMPTY, vec![]);
    let mut c = match *kind {
        "blast" => {
            minted.push(if has("ShipExplosion") { IdKind::ShipExplosion } else { IdKind::Blast });
            let (c, blast) = load_blast(comps, called, data).map_err(&bad)?;
            x.blast = Some(blast);
            c
        }
        _ => {
            let weapon = comps[*of]["id"].as_str().and_then(|w| data.weapon_index(w)).ok_or_else(|| format!("{id}: {of} {}, which no wëap of the bundle is", comps[*of]["id"]))?;
            let row = &data.weapons[weapon as usize];
            if row.kind != if *kind == "shot" { WeaponType::Projectile } else { WeaponType::Beam } {
                return Err(bad(format!("is a {kind} of wëap {}, which fires none", row.id)));
            }
            if called != row.name {
                return Err(bad(format!("is called {called:?}, and a {kind} of wëap {} {:?}", row.id, row.name)));
            }
            crate::scene::check_mounted(data, [weapon]).map_err(|why| format!("{id}: {why}"))?;
            if *kind == "shot" {
                minted.push(IdKind::Projectile);
                load_shot(comps, weapon, data, dump).map_err(&bad)?
            } else {
                minted.push(IdKind::Beam);
                x.beam = Some(beam_state(&comps["BeamState"], weapon, data).map_err(&bad)?);
                beams::beam_of(row)
            }
        }
    };
    // (Such an id is what the room gives each, and nothing else can come under one: `limits::check_id`.)
    if !matches!(uuid.kind(), UuidKind::Minted { kind, .. } if minted.contains(&kind)) {
        return Err(bad(format!("is a {kind}, and no room calls one so")));
    }
    if dump && !has("HurtboxHullComponent") {
        c.hurtbox = None;
    }
    c.movement = Some(crate::scene::parse_movement_state(&comps["MovementState"])?);
    c.create_time = comps.get("ProjectileFireTime").map(|v| num(v, "ProjectileFireTime")).transpose()?;
    if c.create_time.is_some() {
        combat::projectile_animation_at(&mut c, data);
    }
    if dump && !has("AnimationComponent") {
        (c.anim_frames, c.anim_template) = (None, None);
    }
    combat::hitbox_at(&mut c);
    if dump && !has("HitboxHullComponent") {
        c.hitbox = None;
    }
    if let Some(v) = comps.get("TargetComponent") {
        c.target = Some(genesis_uuid(data, &v["target"], "TargetComponent.target")?);
    }
    c.owner = genesis_uuid(data, &comps["Owner"]["owner"], "Owner.owner")?;
    c.source = genesis_uuid(data, &comps["Source"], "Source")?;
    if let Some(v) = comps.get("FiringGroup") {
        c.firing_group = genesis_uuid(data, &v["group"], "FiringGroup.group")?;
        c.firing_group_govt = match v["govt"].as_str() {
            None => None,
            Some(g) => Some(data.govts.iter().position(|x| x.id == g).ok_or_else(|| format!("{id}: FiringGroup.govt names unknown {g}"))? as u16),
        };
    }
    if let Some(v) = comps.get("JamDecisionComponent") {
        c.jam_decision = Some(JamSteer::ALL.into_iter().find(|s| v["steer"] == s.as_str()).ok_or_else(|| format!("{id}: JamDecisionComponent {v}"))?);
    }
    x.family_budget = comps.get("ShotFamilyBudget").map(|v| num(v, "ShotFamilyBudget")).transpose()?;
    if let Some(v) = comps.get("SubCount") {
        x.sub_counts = Some(sub_counts(v, data).map_err(&bad)?);
    }
    x.tractor_pulls = comps.get("TractorShot").map(|v| v == "pull");
    if w.index_of(uuid).is_some() {
        return Err(format!("{id}: two entities of that uuid"));
    }
    let i = w.insert(uuid, c);
    if x != ProjectileExtra::EMPTY {
        *w.group_or_insert::<ProjectileExtra>(i) = x;
    }
    missions::mark_loaded(w, i, comps, data)
}

fn load_shot(comps: &Value, weapon: u16, data: &Data, dump: bool) -> Result<Components, String> {
    let mut c = weapons::shot_of(&data.weapons[weapon as usize], weapon);
    combat::projectile_hurtbox_at(&mut c, data);
    for (k, stat) in [("Shield", &mut c.shield), ("Armor", &mut c.armor)] {
        let Some(v) = comps.get(k) else {
            // (Sent only of one that was hit.)
            if dump {
                *stat = None;
            }
            continue;
        };
        if stat.is_none() {
            return Err(format!("has {k}, and point defense does not hit a shot of wëap {}", data.weapons[weapon as usize].id));
        }
        *stat = Some(crate::scene::parse_stat(v)?);
    }
    if dump {
        let has = |k: &str| comps.get(k).is_some();
        c.guidance &= has("GuidanceComponent");
        c.has_prox_fuse &= has("ProxFuseComponent");
        c.physics = c.physics.filter(|_| has("MovementPhysics"));
        c.hit_types = c.hit_types.filter(|_| has("CollisionHitter"));
        c.vulnerable_to = c.vulnerable_to.filter(|_| has("CollisionVulnurability"));
    }
    Ok(c)
}

/// beam_plugin.ts `BeamState`. (What of it is not here `known::check` misses.)
fn beam_state(v: &Value, weapon: u16, data: &Data) -> Result<BeamState, String> {
    let maybe = |k: &str| v.get(k).map(|v| num(v, "BeamState")).transpose();
    let exit = &v["exitPointData"];
    let at = |k: &str, n: usize| num(&exit[k][n], "BeamState.exitPointData");
    Ok(BeamState {
        weapon,
        point_to_target: v["pointToTarget"] == true,
        exit_point_data: match exit.is_null() {
            true => None,
            false => Some(ExitPointData {
                position: [at("position", 0)?, at("position", 1)?, at("position", 2)?],
                up_compress: [at("upCompress", 0)?, at("upCompress", 1)?],
                down_compress: [at("downCompress", 0)?, at("downCompress", 1)?],
            }),
        },
        hit_dist: maybe("hitDist")?,
        target_hit: genesis_uuid(data, &v["targetHit"], "BeamState.targetHit")?,
        aim_offset: maybe("aimOffset")?.unwrap_or(0.0),
        count_rate: maybe("countRate")?,
    })
}

/// fire_weapon_plugin.ts `SubCounts`. (TypeScript asks with `has` since 19926c6b, so it says no 0 any more; one of an older room is taken for what it says.)
fn sub_counts(v: &Value, data: &Data) -> Result<SubCounts, String> {
    let mut counts = SubCounts::default();
    for (id, n) in v.as_array().into_iter().flatten().map(|e| (&e[0], &e[1])) {
        let weapon = id.as_str().and_then(|id| data.weapon_index(id)).ok_or_else(|| format!("has SubCount {id}, which no wëap of the bundle is"))?;
        let n = crate::intake::whole(n).filter(|n| (0.0..=f64::from(u32::MAX)).contains(n)).ok_or_else(|| format!("has SubCount {id} {n}"))? as u32;
        if n == 0 {
            continue;
        }
        let at = counts.n as usize;
        *counts.entries.get_mut(at).ok_or_else(|| format!("has more than {} wëaps in SubCount", SubCounts::MAX_SUB_KINDS))? = (weapon, n);
        counts.n += 1;
    }
    counts.entries[..counts.n as usize].sort_unstable_by_key(|e| e.0); // (As `SubCounts::incremented` keeps them.)
    Ok(counts)
}

/// A shot's (projectile_plugin.ts `ProjectileBlastSystem`), or a ship's (ship_explosion_plugin.ts).
fn load_blast(comps: &Value, called: &str, data: &Data) -> Result<(Components, Blast), String> {
    let d = &comps["BlastComponent"];
    let of = |k: &str| num(&d[k], "BlastComponent");
    let damage = Damage { shield: of("shield")?, armor: of("armor")?, ionization: of("ionization")?, ionization_color: of("ionizationColor")?,
        pass_through_shield: of("passThroughShield")?, knockback: of("knockback")?, disable_only: d["disableOnly"] == true };
    let (hull, mass, origin) = match (comps.get("BlastRadiusComponent"), comps.get("ShipExplosion")) {
        (Some(r), None) => {
            let r = num(r, "BlastRadiusComponent")?;
            let of = called.strip_suffix(" Blast").and_then(|name| (0..data.weapons.len()).find(|&i| data.weapons[i].name == name && from(&data.weapons[i], r, &damage)));
            (Hull::circle(r), None, of.map(|i| BlastOrigin::Weapon(i as u16)))
        }
        (None, Some(e)) => {
            let mass = num(&e["mass"], "ShipExplosion.mass")?;
            let of = called.strip_suffix(" Explosion").and_then(|name| (0..data.ship_ids.len()).find(|&i| data.ship_names[i] == name && data.ship_mass[i] == mass));
            (Hull::square(combat::ship_explosion_reach(mass)), Some(mass), of.map(|i| BlastOrigin::Ship(i as u32)))
        }
        _ => return Err("is a blast that has not either BlastRadiusComponent or ShipExplosion".into()),
    };
    // (Not a row that may be missing: a bundle has every wëap and shïp of the data, for any record can bring any. DESIGN_BASELINE.md 3.7.)
    let origin = origin.ok_or_else(|| format!("is a blast called {called:?}, and nothing in the bundle that is called so blows up like that"))?;
    // (One at most: a ship's own explosion passes over the wreck, and a shot's blast over whom it hit. That holds under BLAST_FLOCK_RULE 'firerFlagSparesFlock' (firing_group.ts), where
    // `ignoreFirer` is never set. Under 'onlyFirerSpared' the firer would be a second one: `Blast::ignore` would have to hold two, here and in play.)
    let ignore: Vec<&Value> = comps["BlastIgnoreComponent"].as_array().into_iter().flatten().collect();
    if ignore.len() > 1 {
        return Err(format!("has BlastIgnoreComponent with {} in it, and a blast passes over one at most", ignore.len()));
    }
    let mut custom = Vec::new();
    let types: Vec<&str> = comps["CollisionHitter"]["hitTypes"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let mut c = Components::new(Kind::Blast);
    c.hurtbox = Some(hull);
    c.hit_types = comps.get("CollisionHitter").map(|_| TypeSet::from_names(&types, &mut custom));
    if !custom.is_empty() {
        return Err(format!("has CollisionHitter with unknown collision types {custom:?}"));
    }
    Ok((c, Blast { damage, ignore: ignore.first().map(|v| genesis_uuid(data, v, "BlastIgnoreComponent")).transpose()?.flatten(),
        done: comps.get("BlastDone").map(|v| v["done"] == true), ship_explosion_mass: mass, origin }))
}

/// Whether a shot of `w` can leave a blast of the radius `r` that does `d`. (Decay takes of the first two alone.)
fn from(w: &crate::data::WeaponInfo, r: f64, d: &Damage) -> bool {
    let whole = w.damage;
    let decayed = |of: f64, left: f64| left == of || w.decay > 0.0 && left < of.max(0.0) + 1.0;
    w.blast_radius == r && decayed(whole.shield, d.shield) && decayed(whole.armor, d.armor) && Damage { shield: d.shield, armor: d.armor, ..whole } == *d
}

/// What `held` knows.
pub(crate) const HELD: &[&str] = &["ProjectileData", "BeamData", "AnimationComponent", "GuidanceComponent", "ProxFuseComponent", "ProjectileBlastHull", "HurtboxHullComponent",
    "HitboxHullComponent", "CollisionHitter", "CollisionVulnurability", "SubCount", "BlastComponent", "BlastRadiusComponent", "ShipExplosion", "BlastIgnoreComponent", "BlastDone"];

/// What `v`, one of these, holds of `name`, one of `HELD`, of which the digest hashes nothing or not its value; None: nothing. `said`: what the bundle says of it, for the
/// forms that differ. (A hull: which it is. Its place every step sets.)
pub(crate) fn held(name: &str, v: &View, said: &Value) -> Option<Value> {
    let c = v.c?;
    let weapon = c.projectile.or(v.extra.and_then(|x| x.beam).map(|b| b.weapon)).map(|w| &v.data.weapons[w as usize]);
    let blast = v.extra.and_then(|x| x.blast);
    let same = |yes: bool| yes.then(|| said.clone());
    let types = |t: TypeSet| Value::from(t.names());
    let name_of = |u: Uuid| Value::from(v.data.format_uuid(u));
    match name {
        // (`{id}`, or in a dump the row itself.)
        "ProjectileData" | "BeamData" => {
            let id = &weapon?.id;
            Some(if said.get("type").is_some() { v.data.game_data["Weapon"][id].clone() } else { json!({ "id": id }) })
        }
        "AnimationComponent" => {
            c.anim_frames?;
            let id = &weapon?.id;
            Some(if said.get("owner").is_some() { json!({ "owner": "weapon", "id": id }) } else { v.data.game_data["Weapon"][id]["animation"].clone() })
        }
        // guidance.ts `Guidance.firstOrder`
        "GuidanceComponent" => c.guidance.then(|| json!({ "guidance": 1 })),
        "ProxFuseComponent" => c.has_prox_fuse.then(|| true.into()),
        "ProjectileBlastHull" => same(weapon.is_some_and(|w| w.blast_radius != 0.0)),
        "HurtboxHullComponent" => same(c.hurtbox.is_some()),
        "HitboxHullComponent" => same(c.hitbox.is_some()),
        "CollisionHitter" => Some(json!({ "hitTypes": in_order(types(c.hit_types?), &said["hitTypes"]) })),
        "CollisionVulnurability" => Some(json!({ "vulnerableTo": in_order(types(c.vulnerable_to?), &said["vulnerableTo"]) })),
        "SubCount" => {
            let counts = v.extra?.sub_counts?;
            let mut ours: Vec<Value> = counts.entries[..counts.n as usize].iter().map(|&(w, n)| json!([v.data.weapons[w as usize].id, n])).collect();
            // (In the order that is said, which is the Map's. Those that say 0 are not held: `sub_counts`.)
            let mut all: Vec<Value> = said.as_array().into_iter().flatten().map(|e| {
                if e[1].as_f64() == Some(0.0) { e.clone() } else { ours.iter().position(|o| o[0] == e[0]).map(|k| ours.remove(k)).unwrap_or_default() }
            }).collect();
            all.extend(ours);
            Some(all.into())
        }
        "BlastComponent" => {
            let d = blast?.damage;
            let mut o = json!({ "shield": d.shield, "armor": d.armor, "ionization": d.ionization, "ionizationColor": d.ionization_color,
                "passThroughShield": d.pass_through_shield, "knockback": d.knockback });
            if d.disable_only || said.get("disableOnly").is_some() {
                o["disableOnly"] = d.disable_only.into();
            }
            Some(o)
        }
        "BlastRadiusComponent" => match c.hurtbox?.shape() {
            crate::collision::HullShape::Circle { r } => Some(r.into()),
            _ => None,
        },
        "ShipExplosion" => Some(json!({ "mass": blast?.ship_explosion_mass? })),
        "BlastIgnoreComponent" => blast.map(|b| b.ignore.map(name_of).into_iter().collect::<Vec<_>>().into()),
        "BlastDone" => Some(json!({ "done": blast?.done? })),
        _ => None,
    }
}

/// `held`, a Set, in the order of `said`, if they are of the same.
fn in_order(held: Value, said: &Value) -> Value {
    let of = |v: &Value| v.as_array().map(|a| a.iter().map(|x| x.to_string()).collect::<std::collections::BTreeSet<_>>());
    if of(&held) == of(said) && held.as_array().map(Vec::len) == said.as_array().map(Vec::len) { said.clone() } else { held }
}
