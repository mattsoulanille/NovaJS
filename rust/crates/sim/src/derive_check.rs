//! The engine's own derivation (`systems::derive`) against TypeScript's, on every
//! ship of a scene that TypeScript completed: those that the room makes itself (`spawnTemplates`), the fighters of
//! the bays (`fighterTemplates`), and the ships the inputs bring (`added`, `missionShips`). Each has two halves, as
//! `deriveEntityComponents` left it and one step later. The harness writes them into a file beside the bundle
//! (ts_harness/bundle_text.mjs `writeBundle`), which no room reads. A check for the harness
//! (`nova_sim derive <bundle>`): no room runs it.
//!
//! A ship that a record brings takes that step here too: it comes into the room that the harness had for it, with
//! nobody else in it (`alone`), and the engine's own step is played, all of it. Then all that the engine holds of it must be
//! what it holds of TypeScript's, to the bit. So nothing here knows what a step does to a ship that has just come in, and no rule of one can be missing.
//!
//! The templates' ships take none. What is not compared of theirs, by name: what a ship does in its one step (its target, a
//! cloak, where it flies). That no other component of the first step
//! differs is in `known::check_stepped`, and what is left out there in `known::STEPPED`.
//!
//! No ship is left out without a word: each the file has is compared, or in `Report::refused` with
//! its reason, and `check` fails if they do not add up. Whoever runs it says which refusals are right.

use crate::components::*;
use crate::data::{Data, GuidanceKind};
use crate::groups::{Group, NpcExtra, PlayerState, ShipStatus, Whole};
use crate::spill::Spill;
use crate::known;
use crate::state::{self, first_difference};
use crate::systems::player::arrival::{self, Arrival, By};
use crate::systems::player::world_input;
use crate::systems::travel::{self, decayed_speed_cap, OVERSPEED_DECAY_FACTOR};
use crate::systems::{bays, derive, ship, spawn};
use crate::world::{IdKind, Time, Uuid, World};
use detmath::{self as m, Random};
use serde_json::Value;
use std::collections::BTreeMap;

/// How many ships were compared, and what differs.
#[derive(Default, Debug)]
pub struct Report {
    pub ships: usize,
    pub differences: Vec<String>,
    /// Those that were not, and why: a fighter whose shïp is refused, which no ship of this room launches;
    /// an entrant that the engine or already the harness turns away.
    pub refused: Vec<String>,
    /// Of each ship that the scene lists as armed otherwise than its oütfs give (`oddCounts`): whether it was, in any of its arrivals.
    listed: BTreeMap<String, bool>,
}

fn empty() -> World {
    World::new(Time::default(), 1000.0 / 60.0, Random::new(0), 0, 0)
}

fn half((c, parts, status): (Components, ShipParts, ship::GenesisStatus), data: &mut Data) -> World {
    let mut spill = Spill::default();
    let parts = parts.moved(&mut data.spill, &mut spill);
    let mut w = empty();
    let uuid = w.mint(IdKind::Entity);
    let i = w.insert_parts_of(uuid, c, &parts, &spill);
    ship::insert_status(&mut w, i, status);
    w
}

/// All that a template is, to compare.
fn text(c: &Components, p: &ShipParts, s: &Spill, status: &ship::GenesisStatus) -> String {
    format!("{:?} {:?} {:?}", c, Whole(p, s), status)
}

/// What the harness makes the spawn template `key` of (scene_world.mjs `travelBundle`): `<shïp>|<gövt>|<AI type>`.
fn who(key: &str, data: &Data) -> Result<spawn::Who, String> {
    let l: Vec<&str> = key.split('|').collect();
    let &[id, govt, ai] = &l[..] else { return Err(format!("derive: a spawn template {key}")) };
    spawn::Who::of(id, Some(govt).filter(|g| !g.is_empty()), ai.parse().map_err(|_| format!("derive: a spawn template {key}"))?, data)
}

/// Of its first step a ship may name whoever was in the harness's room, a röid it mines above all.
fn know(t: &Value, data: &mut Data) {
    data.strangers.clear();
    for half in ["provided", "derived"] {
        crate::scene::know_the_gone(&t[half], data);
    }
}

/// Whether the shïp of template `t` is refused: noted then.
fn refused(r: &mut Report, data: &Data, name: &str, t: &Value) -> Result<bool, String> {
    let why = crate::scene::ship_index(data, t["derived"]["Ship"]["id"].as_str().ok_or("template Ship.id")?).err();
    r.refused.extend(why.iter().map(|why| format!("{}: {}", name, why)));
    Ok(why.is_some())
}

/// The BayFighterComponent that `bays::fire` gives a fighter of the bay wëap `bay` whose carrier is nobody's.
pub(crate) fn fighter(data: &Data, bay: &str) -> Value {
    let mut own = serde_json::json!({ "bayWeaponId": bay });
    if let Some(b) = data.weapon_index(bay).and_then(|w| data.bays[w as usize].as_ref()) {
        if b.fighter.launch_brake {
            own["launchBrake"] = true.into();
        }
        if let Some(s) = b.fighter.launch_coast {
            own["launchCoast"] = s.into();
        }
    }
    own
}

/// The same after its first step: one that is hardly thrown at all, from a carrier at rest, has braked by then (bays.rs `bay_launch_brake_system`).
pub(crate) fn fighter_a_step_on(data: &Data, bay: &str) -> Value {
    let mut own = fighter(data, bay);
    let throw = data.weapon_index(bay).map_or(f64::INFINITY, |w| data.weapons[w as usize].shot_speed);
    if own.get("launchCoast").is_none() && throw <= bays::BAY_LAUNCH_BRAKE / 60.0 {
        own.as_object_mut().expect("just made").remove("launchBrake");
    }
    own
}

/// The lists of `ts`.
const LISTS: [&str; 4] = ["spawnTemplates", "fighterTemplates", "added", "missionShips"];

/// Compares every ship that TypeScript made of a scene, `ts`, also those that nothing in the
/// room names. `data` is the scene's, loaded.
pub fn check(ts: &Value, data: &mut Data) -> Result<Report, String> {
    let mut r = Report::default();
    if let Some(l) = LISTS.iter().find(|l| !(ts[**l].is_object() || ts[**l].is_array())) {
        return Err(format!("derive: TypeScript's ships have no {l}"));
    }
    // Whatever the room can spawn is there.
    for t in data.travel.spawn.iter().flat_map(|s| &s.templates) {
        let made = |key: &String| who(key, data).is_ok_and(|w| w == t.who);
        if !ts["spawnTemplates"].as_object().is_some_and(|o| o.keys().any(made)) {
            return Err(format!("derive: TypeScript's ships have none for {:?} (shïp {})", t.who, data.ship_ids[t.derived.ship.expect("a ship") as usize]));
        }
    }
    // And nobody is there whom the room cannot make: the engine would refuse him in the middle of play. (Not those that the harness asked for beyond the room's.)
    let beyond = ts["beyond"].as_array().ok_or("derive: TypeScript's ships have no beyond")?;
    for (key, t) in ts["spawnTemplates"].as_object().into_iter().flatten() {
        let name = format!("spawn template {}", key);
        if refused(&mut r, data, &name, t)? {
            continue;
        }
        let it = who(key, data)?;
        if !beyond.iter().any(|b| b == key) && !data.travel.spawn.iter().flat_map(|s| &s.templates).any(|t| t.who == it) {
            return Err(format!("derive: the room has none for TypeScript's {name}"));
        }
        know(t, data);
        let ts = half(spawn::parse_entity(&t["provided"], &name, true, data)?, data);
        let its = spawn::parse_entity(&t["derived"], &name, false, data)?;
        // The engine makes its own: the whole of it, but where the harness put it.
        let mut ours = spawn::template(who(key, data)?, data)?;
        ours.derived.movement = its.0.movement;
        let (mine, theirs) = (text(&ours.derived, &ours.derived_parts, &ours.spill, &ours.status), text(&its.0, &its.1, &data.spill, &its.2));
        let hulk = t["derived"]["DisabledComponent"]["hulk"] == true;
        if mine != theirs || ours.hulk != hulk {
            r.differences.push(format!("{}: {} hulk {}, TS has {} hulk {}", name, mine, ours.hulk, theirs, hulk));
        }
        let ours = half(its, data);
        ship(&mut r, data, &name, ours, Odd::default(), Some((ts, &t["provided"], None)), &|_| false);
    }
    for (bay, t) in ts["fighterTemplates"].as_object().into_iter().flatten() {
        let name = format!("fighter template {}", bay);
        if refused(&mut r, data, &name, t)? {
            continue;
        }
        know(t, data);
        let ts = half(bays::parse_entity(&t["provided"], &name, true, data)?, data);
        let parsed = bays::parse_entity(&t["derived"], &name, false, data)?;
        // The engine makes its own: the whole of it, and as it flies.
        let ours = data.weapon_index(bay).and_then(|w| data.bays[w as usize].as_ref()).ok_or_else(|| format!("{}: none", name))?;
        // (`bays::fire` gives it the way: here from a carrier at rest that heads for 0.)
        let mut derived = ours.derived.clone();
        if let (Some(ms), Some(w)) = (&mut derived.movement, data.weapon_index(bay)) {
            ms.velocity = ms.velocity.add(ms.rotation.unit_vector().scale(data.weapons[w as usize].shot_speed));
        }
        let (mine, its) = (text(&derived, &ours.derived_parts, &ours.spill, &ours.status), text(&parsed.0, &parsed.1, &data.spill, &parsed.2));
        let f = &t["derived"]["BayFighterComponent"];
        let own = fighter(data, bay);
        if mine != its || own != *f {
            r.differences.push(format!("{}: {} {}, TS has {} {}", name, mine, own, its, f));
        }
        let ours = half(parsed, data);
        let carrier = t["carrierSpeed"].as_f64().ok_or_else(|| format!("{}: carrierSpeed", name))?;
        ship(&mut r, data, &name, ours, Odd::default(), Some((ts, &t["provided"], Some(carrier))), &|_| false);
    }
    data.strangers.clear();
    data.begin_log();
    fn odd<'a>(ts: &Value, v: &'a Value) -> Odd<'a> {
        Odd { rounds: v["oddRounds"] == true, counts: ts["oddCounts"] == true, listed: v["uuid"].as_str().filter(|_| ts["oddCounts"].as_array().is_some_and(|l| l.contains(&v["uuid"]))) }
    }
    let added = ts["added"].as_array().map_or(&[][..], |l| l);
    if !added.is_empty() {
        let mut alone = crate::scene::load_beside(&ts["alone"], data).map_err(|e| format!("derive: the room of an arrival's first step (alone): {e}"))?;
        alone.data.begin_log();
        for v in added {
            // (Under that name nobody comes in, in TypeScript either.)
            let no_step = v["uuid"] == "singleton" && v.get("provided").is_none();
            if let Some(a) = arrival(&mut r, &mut alone.data, v, By::AddEntity, "derived", odd(ts, v))?.filter(|_| !no_step) {
                first_step(&mut r, &alone.world, &mut alone.data, a, v)?;
            }
        }
    }
    for v in ts["missionShips"].as_array().into_iter().flatten() {
        arrival(&mut r, data, v, By::Mission, "components", odd(ts, v))?;
    }
    // (Of all its arrivals together: one that leaves may come back with what its oütfs give. And one that was in the room from the start was so armed then,
    // which is in no list here.)
    for (uuid, _) in r.listed.iter().filter(|(uuid, otherwise)| !**otherwise && !data.genesis_names.contains(uuid)) {
        r.differences.push(format!("{uuid}: oddCounts: each time it comes it has what its oütfs give, TS says that it has not"));
    }
    let of = |v: &Value| v.as_object().map_or(0, |o| o.len()) + v.as_array().map_or(0, |a| a.len());
    let there = LISTS.iter().map(|l| of(&ts[*l])).sum::<usize>();
    if r.ships + r.refused.len() != there {
        return Err(format!("derive: {} ships that TypeScript made, {} compared and {} refused", there, r.ships, r.refused.len()));
    }
    Ok(r)
}

/// A ship that an input brings: `v.entity` as the engine reads it of the record against `v[comps]`, the same as TypeScript
/// decodes and derives it, all of it. None: it does not come in.
fn arrival(r: &mut Report, data: &mut Data, v: &Value, by: By, comps: &str, odd: Odd<'_>) -> Result<Option<Arrival>, String> {
    let uuid = v["uuid"].as_str().ok_or("a ship without a uuid")?;
    let name = format!("{} {}", if by == By::Mission { "mission ship" } else { "addEntity of" }, uuid);
    let a = match crate::intake::check(&v["entity"]) {
        Ok(()) => Arrival::read(uuid, &v["entity"], by, data),
        Err(why) => Arrival::unread(uuid, &v["entity"], &why, data),
    };
    if a.is_undecoded() != (v["dropped"] == true) {
        r.differences.push(format!("{}: it decodes: {}, in TS: {}", name, !a.is_undecoded(), v["dropped"] != true));
    }
    if a.is_undecoded() || a.refused.is_some() {
        r.refused.push(format!("{}: {}", name, a.refused.as_deref().unwrap_or("TS cannot decode it")));
        return Ok(None);
    }
    let ours = a.ship.as_ref().expect("it is not refused");
    let ts = loaded(uuid, v, comps, &name, data)?;
    if let Some(what) = first_difference(&state::text(ours), &state::text(&ts)) {
        r.differences.push(format!("{}: {}", name, what));
    }
    if v.get("clock").map(|c| c["leftAt"].as_f64()) != a.clock {
        r.differences.push(format!("{}: CarriedClock {:?}, TS has {}", name, a.clock, v["clock"]));
    }
    // (What the record sends of it nobody derives: it may be of outfits, or of a hull, that the ship no longer has.)
    let sent = |what: &str| v["entity"]["components"].as_array().into_iter().flatten().any(|c| c[0] == what);
    ship(r, data, &name, ours.clone(), odd, None, &sent);
    Ok(Some(a))
}

/// TypeScript's own of the ship `v`, as a room loads it: its `half`.
fn loaded(uuid: &str, v: &Value, half: &str, name: &str, data: &mut Data) -> Result<World, String> {
    let mut c = v[half].clone();
    // (A fighter called home sets out in that step. What it is caught by, no room reads.)
    crate::scene::take_hurt_hull(&mut c, &v["uuid"])?;
    let w = arrival::load(uuid, v["name"].clone(), c, &format!("{}, {}", name, half), data);
    data.strangers.clear();
    w
}

/// The first step of the entrant `a` in the room `alone`, whose world is as the harness's was: afterwards it is TypeScript's, in all that
/// the engine holds of it, or is gone as that one is.
fn first_step(r: &mut Report, alone: &World, data: &mut Data, mut a: Arrival, v: &Value) -> Result<(), String> {
    let name = format!("addEntity of {} ({}), a step later", v["uuid"].as_str().unwrap_or("?"), hull(data, &a.ship.as_ref().expect("it came in").entities[0].c));
    // (The harness puts it in without the clock, which applying a record is there for: the rooms have that.)
    a.clock = None;
    let mut on = alone.clone();
    world_input::apply_add(&mut on, data, &a);
    crate::step_raw(&mut on, data);
    if let Some(why) = on.fault.take() {
        r.differences.push(format!("{name}: the engine cannot: {why}"));
        return Ok(());
    }
    if (on.time.time, on.time.frame) != (v["at"]["time"].as_f64().unwrap_or(f64::NAN), v["at"]["frame"].as_f64().unwrap_or(f64::NAN)) {
        return Err(format!("{name}: it is {:?}, in TypeScript's room {}", on.time, v["at"]));
    }
    let left = v["left"] == true;
    if on.get(a.uuid).is_none() != left {
        r.differences.push(format!("{name}: it has left: {}, in TS: {left}", !left));
    }
    if left || on.get(a.uuid).is_none() {
        return Ok(());
    }
    // (What a load makes good if it is not there.)
    for k in ["OutfitsStateComponent", "WeaponsStateComponent", "ShipPhysicsComponent", "JammingComponent", "RepairComponent", "CloakComponent", "CloakScannerComponent", "IffComponent"] {
        if v["provided"][k].is_null() {
            r.differences.push(format!("{name}: {k}: there, TS has none"));
        }
    }
    let ts = loaded(v["uuid"].as_str().unwrap_or("?"), v, "provided", &name, data)?;
    if let Some(what) = first_difference(&state::text(&only(&ts, a.uuid)), &state::text(&only(&on, a.uuid))) {
        r.differences.push(format!("{name}: {what}"));
    }
    Ok(())
}

/// The ship `uuid` of `w` in a world of its own, without what is a room's, or is told in two ways: where its hull lay when it was last posed, which
/// every step does before it looks at one, a stellar's target that is empty, and what an NPC has of the full AI, with nothing in it: it once had something,
/// and none reads the same (`first_difference` has the rest).
fn only(w: &World, uuid: Uuid) -> World {
    let mut o = empty();
    let i = o.insert_copy(uuid, w, w.index_of(uuid).expect("it is there"));
    o.pilots.extend(w.pilots.iter().filter(|p| p.uuid == uuid).cloned());
    o.aggression.extend(w.aggression.iter().filter(|p| p.victim == uuid).copied());
    o.haggles.extend(w.haggles.iter().filter(|p| p.ship == uuid).copied());
    let c = &mut o.entities[i].c;
    for h in [&mut c.hitbox, &mut c.hurtbox].into_iter().flatten() {
        h.stamp_pose(0.0, 0.0, 0.0, 0.0, None);
    }
    if let Some(p) = o.group_mut::<PlayerState>(i) {
        p.stellar.get_or_insert_default();
    }
    if o.group::<NpcExtra>(&o.entities[i].c) == Some(&NpcExtra::EMPTY) {
        o.entities[i].c.npc_extra = None;
    }
    o
}

/// What a scene says of its records: that they send a ship what its oütfs do not give. `arrival` compares it as it was sent.
#[derive(Clone, Copy, Default)]
struct Odd<'a> {
    /// Lists of rounds.
    rounds: bool,
    /// How many of each wëap (many_pilots.mjs --values), or what its wëaps are in another game (missing_ids.mjs).
    counts: bool,
    /// The same, said of this one ship (its uuid): then it must be so, in one of its arrivals.
    listed: Option<&'a str>,
}

fn hull<'a>(data: &'a Data, c: &Components) -> &'a str {
    c.ship.map_or("?", |s| &data.ship_ids[s as usize])
}

/// `provided`: of a template's ship, the one a step later as TS has it, and the bundle's own components of it, for what the engine
/// makes anew and so does not read (`known::PROVIDED`); of a fighter, how fast its carrier flew in that step. `sent`: whether a record sent it that component.
fn ship(r: &mut Report, data: &Data, name: &str, mut w: World, odd: Odd<'_>, provided: Option<(World, &Value, Option<f64>)>, sent: &dyn Fn(&str) -> bool) {
    r.ships += 1;
    let of = hull(data, &w.entities[0].c).to_string();
    let mut differs = |what: &str, ours: &dyn std::fmt::Debug, ts: &dyn std::fmt::Debug| {
        r.differences.push(format!("{} ({}): {}: {:?}, TS has {:?}", name, of, what, ours, ts));
    };
    macro_rules! same {
        ($what:expr, $ours:expr, $ts:expr) => {{
            let (ours, ts) = ($ours, $ts);
            if ours != ts {
                differs($what, &ours, &ts);
            }
        }};
    }
    let c = &w.entities[0].c;
    let status = |w: &World| w.group::<ShipStatus>(&w.entities[0].c).copied().unwrap_or(ShipStatus::EMPTY);
    if data.stage.has_ship() {
        let (Some(at), Some(p)) = (c.ship, w.parts(c)) else { return differs("ShipData", &"none", &"") };
        let Some(outfits) = p.outfits_in(w.spill()) else { return differs("OutfitsState", &"none", &"") };
        let d = derive::derive(at, outfits, data);
        // (All of the bits.)
        let bits = |p: &ShipPhysics| (p.num.map(f64::to_bits), p.flag);
        same!("ShipPhysicsComponent", Some(bits(&d.ship_physics)), p.ship_physics.as_ref().map(bits));
        if !sent("JammingComponent") {
            same!("JammingComponent", Some(d.jamming.map(f64::to_bits)), p.jamming.map(|j| j.map(f64::to_bits)));
        }
        // (Where a record sends lists of rounds that the oütfs do not give, TS says so; that the engine has them as TS has them, `arrival` says.)
        let lists = !odd.rounds;
        let rounds = |s: &WeaponSlot| data.weapon_state_statics[s.statics].ammo_outfits.as_ref();
        if odd.rounds && !p.state_in(w.spill()).into_iter().flatten().any(|s| d.weapons_state.iter().any(|g| g.weapon == s.weapon && rounds(g) != rounds(s))) {
            differs("WeaponsStateComponent, oddRounds", &"the rounds that its oütfs give", &"others");
        }
        let slot = |s: &WeaponSlot| {
            let st = &data.weapon_state_statics[s.statics];
            (s.weapon, s.count.to_bits(), s.fire_group, [st.reach, st.sub_reach, st.suicide_reach].map(|r| r.map(f64::to_bits)),
                st.turreted, st.ammo_outfits.clone().filter(|_| lists))
        };
        // (A launcher that is its own round leaves its wëap when it is gone: what a record sends of such a ship is as it was.)
        let own_round = |s: &WeaponSlot| data.weapon_mounts[s.weapon as usize].supply.iter().any(|&o| data.outfit_mounts[o as usize].weapons.iter().any(|m| m.0 == s.weapon));
        let (given, has) = (Some(d.weapons_state.iter().map(slot).collect::<Vec<_>>()), p.state_in(w.spill()).map(|s| s.iter().map(slot).collect::<Vec<_>>()));
        if let Some(uuid) = odd.listed.filter(|_| sent("WeaponsStateComponent")) {
            *r.listed.entry(uuid.to_string()).or_default() |= given != has;
        } else if !(sent("WeaponsStateComponent") && (odd.counts || p.state_in(w.spill()).into_iter().flatten().any(own_round))) {
            same!("WeaponsStateComponent", given, has);
        }
        let s = status(&w);
        same!("RepairComponent", Some(d.caps.repair), s.repair);
        same!("CloakComponent", Some(d.caps.cloak), s.cloak);
        same!("CloakScannerComponent", Some(d.caps.cloak_scanner), s.cloak_scanner);
        same!("IffComponent", Some(d.caps.iff), s.iff);
    }
    let Some((ts, raw, carrier)) = provided else { return };
    let mut launched = w.entities[0].c.movement.map_or(0.0, |m| m.velocity.length());
    // One that jumps away at once begins it in that step, and brakes for it before its top speed is looked at. The engine's own systems say by how much.
    if raw["JumpSequence"].is_object() {
        let (jump, speed) = travel::first_step_of_a_departure(&mut w, data, 0);
        same!("JumpSequence", Ok(jump), travel::parse_jump(&raw["JumpSequence"], name));
        launched = speed;
    }
    derive::complete(&mut w, data);
    if let Err(why) = known::check_stepped(&w, data, raw, name) {
        r.differences.push(why);
        return;
    }
    let (a, b) = (&w.entities[0].c, &ts.entities[0].c);
    same!("CollisionVulnurability", a.vulnerable_to, b.vulnerable_to);
    same!("AnimationComponent", (a.animation, a.anim_frames, a.anim_template), (b.animation, b.anim_frames, b.anim_template));
    same!("ProjectileFireTime", a.create_time.is_some(), b.create_time.is_some());
    // The step's movers on a fighter (`complete` runs none; in a room the engine's own do it, and the traces compare that):
    // what a bay's throw is above its own top speed bleeds off (afterburner_plugin.ts `decayedSpeedCap`), and on its way to its slot
    // it flies in its carrier's frame, its own top speed on top of the carrier's (npc_formation.ts `formationJoinSpeedCap`). (The
    // harness's carrier starts at rest and drifts where there is gravity.)
    let mut physics = a.physics;
    if let (Some(speed), Some(p)) = (carrier, physics.as_mut()) {
        let base = w.parts(a).and_then(|x| x.ship_physics.as_ref());
        let (own, acceleration) = base.map_or((p.max_velocity, p.acceleration), |x| (x.speed(), x.acceleration()));
        p.max_velocity = m::js_max(decayed_speed_cap(own, launched, acceleration * OVERSPEED_DECAY_FACTOR, 1.0 / 60.0), speed + own);
    }
    let s = status(&w);
    same!("MovementPhysics", physics, b.physics);
    same!("TargetComponent", a.target.is_some(), b.target.is_some());
    same!("MovementState", a.movement.is_some(), b.movement.is_some());
    let kind = |c: &Components| c.hitbox.map(|h| std::mem::discriminant(&h.shape()));
    same!("HitboxHullComponent", kind(a), kind(b));
    let bits = |s: Stat| [s.current, s.max, s.min, s.recharge].map(f64::to_bits);
    // One that comes with less than all of it has recharged since, for a step, and one that drains has drained: to the bit. And a
    // cloak has begun to take its shields.
    let step = 1.0 / 60.0;
    let cloaked = raw["CloakActiveComponent"]["active"] == true;
    let stat = |ours: Option<Stat>, ts: Option<Stat>| (ours.map(|s| bits(match ts {
        Some(t) if cloaked && t.current < s.current => Stat { current: t.current, ..s },
        Some(t) if t.current == m::js_max(s.min, m::js_min(s.max, s.current + s.recharge * step)) => Stat { current: t.current, ..s },
        _ => s,
    })), ts.map(bits));
    let (x, y) = stat(a.shield, b.shield);
    same!("Shield", x, y);
    let (x, y) = stat(a.armor, b.armor);
    same!("Armor", x, y);
    if !data.stage.has_ship() {
        return;
    }
    let (p, q) = (w.parts(a).expect("its parts"), ts.parts(b).expect("its parts"));
    let (x, y) = stat(p.fuel, q.fuel);
    same!("Fuel", x, y);
    // (TS's step took it out, before it came to the hold: a mission's ship whose owner is not in the harness's room.)
    if raw["Cargo"].is_array() || !raw["MissionShipComponent"].is_object() {
        same!("Cargo", p.cargo_in(w.spill()), q.cargo_in(ts.spill()));
    }
    // What TS's step has made of every wëap's clock: as a rule nothing has fired, and the engine's list is empty until it looks.
    // (Nor has TS made any for a ship whose triggers it does not look at. A point defense gun has gone on to its
    // next exit where a shot was refused.)
    let idle = !raw["DisabledComponent"].is_null() || !raw["FoldState"].is_null();
    let clocks = raw["WeaponsComponent"].as_array().map(|l| l.iter().map(|e| {
        let of = e[0].as_str().unwrap_or("?");
        let pd = data.weapon_index(of).is_some_and(|w| matches!(data.weapons[w as usize].guidance, GuidanceKind::PointDefense | GuidanceKind::PointDefenseBeam));
        let mut clock = e[1].clone();
        if pd && clock["exitIndex"].is_number() {
            clock["exitIndex"] = 0.into();
        }
        // (Its last shot's uuid is of the harness's world.)
        let num = |k: &str| clock[k].as_f64().map(f64::to_bits);
        (of, (["lastFired", "burstCount", "exitIndex"].map(num), ["reloadingBurst", "wasFiring"].map(|k| clock[k].as_bool()), !clock["lastShot"].is_null()))
    }).collect::<Vec<_>>());
    let unused = { let l = crate::components::WeaponLocal::default(); ([l.last_fired, l.burst_count, l.exit_index].map(|v| Some(v.to_bits())), [l.reloading_burst, l.was_firing].map(Some), false) };
    if !(idle && clocks.as_ref().is_some_and(|l| l.is_empty())) {
        // (By wëap: in TS they lie as they were first asked for, and nothing goes by that.)
        let sorted = |mut l: Vec<(_, _)>| { l.sort_by_key(|c: &(&str, ([Option<u64>; 3], [Option<bool>; 2], bool))| c.0); l };
        same!("WeaponsComponent", p.weapons_local.as_ref().map(|_| sorted(p.state_in(w.spill()).into_iter().flatten().map(|s| (data.weapon_id(s), unused)).collect())), clocks.map(sorted));
    }
    let num = |v: &Value| v.as_f64().map(f64::to_bits);
    same!("VulnerableToPD", s.vulnerable_to_pd.is_some(), !raw["VulnerableToPD"].is_null());
    let ion = &raw["Ionization"];
    same!("Ionization", s.ionization.map(|s| bits(s).map(Some)), ion.is_object().then(|| ["current", "max", "min", "recharge"].map(|k| num(&ion[k]))));
    same!("IonizationColorComponent", s.ionization_color.map(f64::to_bits), num(&raw["IonizationColorComponent"]["color"]));
    if !data.stage.has_player() {
        return;
    }
    same!("FoldState", s.fold.map(f64::to_bits), num(&raw["FoldState"]["progress"]));
    let (Some(x), Some(y)) = (w.group::<PlayerState>(a), ts.group::<PlayerState>(b)) else { return };
    same!("ActiveSecondaryWeapon", x.active_secondary, y.active_secondary);
    same!("TargetIndexComponent", x.target_index, y.target_index);
}
