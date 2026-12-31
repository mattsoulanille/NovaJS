//! The engine's own derivation (`systems::derive`) against TypeScript's, on every
//! ship of a scene that TypeScript completed: those that the room makes itself (`spawnTemplates`), the fighters of
//! the bays (`fighterTemplates`), and the ships the inputs bring (`added`, `missionShips`). Each has two halves, as
//! `deriveEntityComponents` left it and one step later. The harness writes them into a file beside the bundle
//! (ts_harness/bundle_text.mjs `writeBundle`), which no room reads. A check for the harness
//! (`nova_sim derive <bundle>`): no room runs it.
//!
//! What is not compared, by name: what a ship does in its one step (its target, a cloak, where it
//! flies). That no other component of the first step
//! differs is in `known::check_stepped`, and what is left out there in `known::STEPPED`.
//!
//! No ship is left out without a word: each the file has is compared, or in `Report::refused` with
//! its reason, and `check` fails if they do not add up. Whoever runs it says which refusals are right.

use crate::components::*;
use crate::data::{Data, GuidanceKind};
use crate::groups::{Group, PlayerState, ShipStatus, Whole};
use crate::spill::Spill;
use crate::known;
use crate::state::{self, first_difference};
use crate::systems::player::arrival::{self, Arrival, By};
use crate::systems::player::control::STRICT_PLAY_SPEED_FACTOR;
use crate::systems::travel::{decayed_speed_cap, OVERSPEED_DECAY_FACTOR};
use crate::systems::{bays, derive, ionization, ship, spawn, travel};
use crate::world::{IdKind, Time, World};
use detmath::{self as m, Random};
use serde_json::Value;

/// How many ships were compared, and what differs.
#[derive(Default, Debug)]
pub struct Report {
    pub ships: usize,
    pub differences: Vec<String>,
    /// Those that were not, and why: a fighter whose shïp is refused, which no ship of this room launches;
    /// an entrant that the engine or already the harness turns away.
    pub refused: Vec<String>,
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
        ship(&mut r, data, &name, ours, Odd::default(), Some((ts, &t["provided"])), Some(None), None, false, &|_| false);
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
        ship(&mut r, data, &name, ours, Odd::default(), Some((ts, &t["provided"])), Some(Some(carrier)), None, false, &|_| false);
    }
    data.strangers.clear();
    data.begin_log();
    for (list, by, comps) in [("added", By::AddEntity, "derived"), ("missionShips", By::Mission, "components")] {
        for v in ts[list].as_array().into_iter().flatten() {
            arrival(&mut r, data, v, by, comps, Odd { rounds: ts["oddRounds"] == true, counts: ts["oddCounts"] == true, listed: ts["oddCounts"].as_array().is_some_and(|l| l.contains(&v["uuid"])) })?;
        }
    }
    let of = |v: &Value| v.as_object().map_or(0, |o| o.len()) + v.as_array().map_or(0, |a| a.len());
    let there = LISTS.iter().map(|l| of(&ts[*l])).sum::<usize>();
    if r.ships + r.refused.len() != there {
        return Err(format!("derive: {} ships that TypeScript made, {} compared and {} refused", there, r.ships, r.refused.len()));
    }
    Ok(r)
}

/// A ship that an input brings: `v.entity` as the engine reads it of the record against `v[comps]`, the same as TypeScript
/// decodes and derives it, all of it; and an entrant's first step.
fn arrival(r: &mut Report, data: &mut Data, v: &Value, by: By, comps: &str, odd: Odd) -> Result<(), String> {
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
        return Ok(());
    }
    let ours = a.ship.expect("it is not refused");
    let mut load = |half: &str| {
        let mut c = v[half].clone();
        // (A fighter called home sets out in that step. What it is caught by, no room reads.)
        crate::scene::take_hurt_hull(&mut c, &v["uuid"])?;
        let w = arrival::load(uuid, v["name"].clone(), c, &format!("{}, {}", name, half), data);
        data.strangers.clear();
        w
    };
    let (ts, provided) = (load(comps)?, if by == By::AddEntity { Some(load("provided")?) } else { None });
    if let Some(what) = first_difference(&state::text(&ours), &state::text(&ts)) {
        r.differences.push(format!("{}: {}", name, what));
    }
    if v.get("clock").map(|c| c["leftAt"].as_f64()) != a.clock {
        r.differences.push(format!("{}: CarriedClock {:?}, TS has {}", name, a.clock, v["clock"]));
    }
    // (What the record sends of it nobody derives: it may be of outfits, or of a hull, that the ship no longer has.)
    let sent = |what: &str| v["entity"]["components"].as_array().into_iter().flatten().any(|c| c[0] == what);
    let clock = v["at"]["time"].as_f64().zip(v["at"]["frame"].as_f64()).map(|(time, frame)| Time { time, frame, delta_s: 1.0 / 60.0, delta_ms: 1000.0 / 60.0 });
    let landed = v["left"] == true && sent("EscortLanding");
    ship(r, data, &name, ours, odd, provided.map(|w| (w, &v["provided"])), None, clock, landed, &sent);
    Ok(())
}

/// What a scene says of its records: that they send a ship what its oütfs do not give. `arrival` compares it as it was sent.
#[derive(Clone, Copy, Default)]
struct Odd {
    /// Lists of rounds.
    rounds: bool,
    /// How many of each wëap (many_pilots.mjs --values), or what its wëaps are in another game (missing_ids.mjs).
    counts: bool,
    /// The same, said of this one ship: then it must be so.
    listed: bool,
}

fn hull<'a>(data: &'a Data, c: &Components) -> &'a str {
    c.ship.map_or("?", |s| &data.ship_ids[s as usize])
}

/// `provided`: the ship one step later as TS has it, and the bundle's own components of it, for what the engine
/// makes anew and so does not read (`known::PROVIDED`). `template`: of a template's ship; of a
/// fighter, how fast its carrier flew in that step. `clock`: of the step that the harness took with a ship of a record. `landed`: an escort that was
/// over the stellar it had orders for, and so left the room in that step. `sent`: whether a record sent it that component.
fn ship(r: &mut Report, data: &Data, name: &str, mut w: World, odd: Odd, provided: Option<(World, &Value)>, template: Option<Option<f64>>, clock: Option<Time>, landed: bool, sent: &dyn Fn(&str) -> bool) {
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
        // (A scene whose records send lists of rounds that the oütfs do not give says so; that the engine has them as TS has them, `arrival` says.)
        let lists = !(odd.rounds && sent("WeaponsStateComponent"));
        let slot = |s: &WeaponSlot| {
            let st = &data.weapon_state_statics[s.statics];
            (s.weapon, s.count.to_bits(), s.fire_group, [st.reach, st.sub_reach, st.suicide_reach].map(|r| r.map(f64::to_bits)),
                st.turreted, st.ammo_outfits.clone().filter(|_| lists))
        };
        // (A launcher that is its own round leaves its wëap when it is gone: what a record sends of such a ship is as it was.)
        let own_round = |s: &WeaponSlot| data.weapon_mounts[s.weapon as usize].supply.iter().any(|&o| data.outfit_mounts[o as usize].weapons.iter().any(|m| m.0 == s.weapon));
        let (given, has) = (Some(d.weapons_state.iter().map(slot).collect::<Vec<_>>()), p.state_in(w.spill()).map(|s| s.iter().map(slot).collect::<Vec<_>>()));
        if sent("WeaponsStateComponent") && odd.listed {
            if given == has {
                differs("oddCounts", &"it has what its oütfs give", &"that it has not");
            }
        } else if !(sent("WeaponsStateComponent") && (odd.counts || p.state_in(w.spill()).into_iter().flatten().any(own_round))) {
            same!("WeaponsStateComponent", given, has);
        }
        let s = status(&w);
        same!("RepairComponent", Some(d.caps.repair), s.repair);
        same!("CloakComponent", Some(d.caps.cloak), s.cloak);
        same!("CloakScannerComponent", Some(d.caps.cloak_scanner), s.cloak_scanner);
        same!("IffComponent", Some(d.caps.iff), s.iff);
    }
    let Some((ts, raw)) = provided else { return };
    let mut launched = w.entities[0].c.movement.map_or(0.0, |m| m.velocity.length());
    // A ship on its way out, one that was let go say, has no jump under way when it comes in: it begins one in that step, and
    // brakes for it before its top speed is looked at. The engine's own systems say by how much.
    if raw["JumpSequence"].is_object() && !sent("JumpSequence") {
        let (jump, speed) = travel::first_step_of_a_departure(&mut w, data, 0);
        same!("JumpSequence", Ok(jump), travel::parse_jump(&raw["JumpSequence"], name));
        launched = speed;
    }
    derive::complete(&mut w, data);
    // (An entrant comes in the scene it is of, where the digest has all of it.)
    if template.is_some() {
        if let Err(why) = known::check_stepped(&w, data, raw, name) {
            r.differences.push(why);
            return;
        }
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
    if let (Some(speed), Some(p)) = (template.flatten(), physics.as_mut()) {
        let base = w.parts(a).and_then(|x| x.ship_physics.as_ref());
        let (own, acceleration) = base.map_or((p.max_velocity, p.acceleration), |x| (x.speed(), x.acceleration()));
        p.max_velocity = m::js_max(decayed_speed_cap(own, launched, acceleration * OVERSPEED_DECAY_FACTOR, 1.0 / 60.0), speed + own);
    }
    // (One that a record sends may be of the outfits or the hull it had. EffectiveMovementPhysicsSystem has made it anew in that step.
    // A ship that comes with an ion charge has lost a step's worth of it by then.)
    let mut s = status(&w);
    // (One that lands in that step is gone before its charge has its turn: EscortLandingSystem comes before IonizedSystem.)
    if !landed {
        ionization::ionization_recharge_at(&mut s, 1.0 / 60.0);
    }
    let uncharged = w.parts(a).and_then(|p| p.ship_physics.as_ref()).map(crate::systems::ship::get_ship_movement_physics);
    let own = uncharged.zip(w.parts(a).and_then(|p| p.ship_physics.as_ref())).map(|(own, p)| {
        let (acceleration, turn) = ionization::ion_slowdown(s.ionization.as_ref(), p.turn_rate());
        // (And a pilot of strict play has a lower top speed.)
        let strict = if w.group::<PlayerState>(a).is_some_and(|p| p.strict == Some(true)) { STRICT_PLAY_SPEED_FACTOR } else { 1.0 };
        MovementPhysics { acceleration: own.acceleration * acceleration, turn_rate: own.turn_rate * turn, max_velocity: own.max_velocity * strict, ..own }
    });
    // (And whoever comes out of hyperspace faster than its top speed slows down to it, as a fighter thrown out does.)
    let slowing = own.zip(w.parts(a).and_then(|p| p.ship_physics.as_ref())).map(|(p, x)| MovementPhysics {
        max_velocity: decayed_speed_cap(p.max_velocity, launched, x.acceleration() * OVERSPEED_DECAY_FACTOR, 1.0 / 60.0), ..p });
    // (Whom no record sent any has what is its own.)
    if template.is_none() && (own == b.physics || slowing == b.physics) && (a.physics == uncharged || sent("MovementPhysics")) {
        physics = b.physics;
    }
    // (One that comes in the middle of a jump goes on with it in that step, and flies by the jump's speeds when it burns, or it has paid for it. And one that comes
    // with the trigger held and so many guns that they reload within the harness's two steps fires: the engine's own systems say how.)
    let jumps = template.is_none() && sent("JumpSequence");
    let fires = template.is_none() && sent("WeaponsStateComponent") && w.parts(a).and_then(|p| p.state_in(w.spill())).into_iter().flatten().any(|s| s.firing);
    let mut played = None;
    if jumps || fires {
        let Some(at) = clock else { return differs("its first step", &"it jumps or fires", &"no clock of it") };
        let mut on = w.clone();
        on.time = at;
        *on.group_or_insert::<ShipStatus>(0) = s;
        if jumps {
            same!("JumpSequence", travel::first_step_of_a_jump(&mut on, data, 0), ts.group::<crate::groups::TravelState>(b).and_then(|t| t.jump));
            physics = on.entities[0].c.physics;
        }
        if fires {
            // (The harness's room has the scene's rules, by which a shot may be one too many.)
            on.in_force = crate::rules::InForce { limits: data.limits[data.rules.limits_original as usize].expect("`rules::check`"), point_defense_novajs: !data.rules.point_defense_original };
            crate::systems::weapons::weapons_system(&mut on, data);
        }
        played = Some(on);
    }
    let after = played.as_ref().unwrap_or(&w);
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
    let (x, y) = stat(after.parts(&after.entities[0].c).and_then(|p| p.fuel), q.fuel);
    same!("Fuel", x, y);
    // (TS's step took it out, before it came to the hold: a mission's ship whose owner is not in the harness's room.)
    if raw["Cargo"].is_array() || !raw["MissionShipComponent"].is_object() {
        same!("Cargo", p.cargo_in(w.spill()), q.cargo_in(ts.spill()));
    }
    // What TS's step has made of every wëap's clock: as a rule nothing has fired, and the engine's list is empty until it looks.
    // (Nor has TS made any for a ship whose triggers it does not look at. A point defense gun has gone on to its
    // next exit where a shot was refused.)
    // (Nor for one that came disabled and is so no more: its armor is above the threshold, and that step repaired it after its guns' turn.)
    let disabled = !raw["DisabledComponent"].is_null();
    let repaired = !disabled && sent("DisabledComponent");
    let idle = disabled || repaired || !raw["FoldState"].is_null();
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
    let none_made = idle && clocks.as_ref().is_some_and(|l| l.is_empty());
    {
        let p = after.parts(&after.entities[0].c).expect("its parts");
        let local = p.local_in(after.spill());
        let clock = |k: usize| {
            let l = local.and_then(|l| l.get(k)).filter(|l| fires && !l.absent).copied().unwrap_or_default();
            ([l.last_fired, l.burst_count, l.exit_index].map(|v| Some(v.to_bits())), [l.reloading_burst, l.was_firing].map(Some), l.last_shot.is_some())
        };
        // (By wëap: in TS they lie as they were first asked for, and nothing goes by that.)
        let sorted = |mut l: Vec<(_, _)>| { l.sort_by_key(|c: &(&str, ([Option<u64>; 3], [Option<bool>; 2], bool))| c.0); l };
        if none_made {
            // (Then none of the engine's has moved either.)
            let slots = p.state_in(after.spill()).map_or(0, |l| l.len());
            let unused = { let l = crate::components::WeaponLocal::default(); ([l.last_fired, l.burst_count, l.exit_index].map(|v| Some(v.to_bits())), [l.reloading_burst, l.was_firing].map(Some), false) };
            same!("WeaponsComponent of an idle ship", (0..slots).filter(|&k| clock(k) != unused).count(), 0);
        } else {
            same!("WeaponsComponent", p.weapons_local.as_ref().map(|_| sorted(p.state_in(after.spill()).into_iter().flatten().enumerate()
                .map(|(k, s)| (data.weapon_id(s), clock(k))).collect())), clocks.map(sorted));
        }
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
