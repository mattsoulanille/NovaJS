//! What a bundle's entities hold and the engine would lose without a word. Every
//! value of every component of every one of them is one of three:
//!
//! * **read**: the entity as loaded holds it. That is asked of the entity, not of
//!   a list: what its encoder (digest/components.rs) writes must be what the bundle
//!   has, however deep, and no more. A component the digest does not hash has no
//!   encoder: it is there if `unhashed` says so, and `READ` names its fields.
//! * **an exception** (`PASSES`): it is not read, and neither the trace, the digest
//!   nor any later step can tell. Each has its reason and what fails if that is wrong.
//! * **refused**: whatever is left, by its name; what the engine has never heard
//!   of too.
//!
//! An entity is somebody's ship in genesis, a pilot who comes in or a mission's ship (their
//! records), one of the templates of the ships the engine makes itself,
//! the world's own (`statics`), or a shot, a beam or a blast that a joiner finds (`flying`; systems/in_flight.rs).
//! `systems::player::PLAYER_COMPONENTS` and the `UNSUPPORTED_*` lists say which
//! components a stage does not support; this is for those they do not name.
//! tests/known.rs changes every value there is and holds the exceptions against `PASSES`, both ways.
//! ts_harness/unread.mjs asks the TypeScript whether it reads one of them,
//! ts_harness/refusal_names.mjs holds the names here against the TypeScript's,
//! ts_harness/component_sweep.mjs plays each on every kind of ship against it.

use crate::components::{Components, Kind, ShipParts};
use crate::data::Data;
use crate::digest::components::{encoders, COMPONENTS};
use crate::digest::{Sink, View};
use crate::groups::ShipStatus;
use crate::systems::in_flight;
use crate::world::{Uuid, World};
use serde_json::Value;

/// What a bundle may say and nobody reads here: [of which entities, what (and all that lies in it), why it is no
/// loss, what fails if it is one]. `Stat` is any of `STATS`; `unread` is ts_harness/unread.mjs, which puts nonsense there in
/// the TypeScript's own rooms, or a trap that says who reads it, and wants the same trace and digests of every scene.
pub const PASSES: &[(Of, &str, &str, &str)] = &[
    (Of::All, "Stat.lastSent", "core/stat.ts: nobody reads it", "unread"),
    (Of::All, "Stat.wrappedCurrent.changed", "core/stat.ts: for getDelta alone, which no system calls", "unread"),
    (Of::All, "Stat.wrappedMax.changed", "as wrappedCurrent's", "unread"),
    (Of::All, "Stat.wrappedMin.changed", "as wrappedCurrent's", "unread"),
    (Of::All, "Stat.wrappedRecharge.changed", "as wrappedCurrent's", "unread"),
    (Of::All, "HitboxHullComponent", "core/collisions_plugin.ts: where the hull lay when it was last posed, which every \
        step does before it looks at one. Which hull it is the shïp's sheet says, or the röid", "unread"),
    (Of::SpawnTemplate, "MovementState", "where the harness made it: spawn::insert_template puts each where it is to be, as it is to \
        fly", "fleet_spawner (plant 247)"),
    (Of::World, "AsteroidData.prefix", "its plug-in", "unread"),
    (Of::World, "AsteroidData.writerPrefix", "as prefix", "unread"),
    (Of::World, "AsteroidData.particles", "combat/asteroid_plugin.ts: for the AsteroidBreakEvent, which only the display hears", "unread"),
    (Of::World, "AsteroidData.explosion", "as particles", "unread"),
    (Of::World, "AsteroidData.debrisAnimation", "the picture of its boxes. That it has one is read (`rock`), and whose it is comes with `encounters.asteroids`", "unread"),
    (Of::World, "PlanetData.animation", "its picture: the engine has the AnimationComponent, which must be this one where there is one", "unread"),
    (Of::World, "PlanetData.animationDelay", "how it is drawn", "unread"),
    (Of::World, "PlanetData.firstFrameBetween", "how it is drawn", "unread"),
    (Of::World, "PlanetData.firstFrameBias", "how it is drawn", "unread"),
    (Of::World, "PlanetData.randomFrameOrder", "how it is drawn", "unread"),
    (Of::World, "PlanetData.name", "for the words of a refused landing alone, which the display says", "unread"),
    (Of::World, "PlanetData.prefix", "its plug-in", "unread"),
    (Of::World, "PlanetData.writerPrefix", "its plug-in", "unread"),
    (Of::World, "PlanetData.position", "travel/make_planet.ts: where it was made. Where it is its MovementState says", "unread"),
    (Of::World, "PlanetData.weapon.id", "travel/make_planet.ts: what it was armed with. What it has its WeaponsStateComponent says", "unread"),
    (Of::World, "PlanetData.defense", "spawn/defense_fleet_system.ts reads it as the room is made: `defenseFleets` has what comes of it", "unread"),
    (Of::World, "PlanetData.domination.tribute", "encounters/tribute.ts: the client's sum of a day, which comes as an input", "unread"),
    (Of::World, "PlanetData.domination.alwaysDominated", "player/dominated.ts: for a new pilot, in the client", "unread"),
    (Of::World, "PlanetData.destruction", "combat/projectile_plugin.ts and beam_plugin.ts: a stellar has no CollisionVulnerability, so nothing hits one, planet-type shots neither, and it has nothing to destroy", "unread"),
    (Of::World, "PlanetData.deadly", "as destruction", "unread"),
    (Of::World, "PlanetData.physics", "as destruction", "unread"),
    (Of::World, "PlanetData.vulnerableTo", "as destruction", "unread"),
    (Of::World, "PlanetData.barDesc", "the spaceport's (spaceport/, economy/): what is bought there comes as an input with what it does", "unread"),
    (Of::World, "PlanetData.barPict", "as barDesc", "unread"),
    (Of::World, "PlanetData.landingDesc", "as barDesc", "unread"),
    (Of::World, "PlanetData.landingFee", "as barDesc", "unread"),
    (Of::World, "PlanetData.landingPict", "as barDesc", "unread"),
    (Of::World, "PlanetData.loopSpaceportSound", "as barDesc", "unread"),
    (Of::World, "PlanetData.spaceportSound", "as barDesc", "unread"),
    (Of::World, "PlanetData.specialTech", "as barDesc", "unread"),
    (Of::World, "PlanetData.techLevel", "as barDesc", "unread"),
    (Of::World, "PlanetData.tradeTiers", "as barDesc", "unread"),
    (Of::World, "PlanetData.typeDescription", "as barDesc", "unread"),
    (Of::World, "PlanetData.flags.buysAnyOutfit", "as barDesc", "unread"),
    (Of::World, "PlanetData.flags.hasBar", "as barDesc", "unread"),
    (Of::World, "PlanetData.flags.hasCommodityExchange", "as barDesc", "unread"),
    (Of::World, "PlanetData.flags.hasOutfitter", "as barDesc", "unread"),
    (Of::World, "PlanetData.flags.hasShipyard", "as barDesc", "unread"),
];

/// The fields that are read of each component without an encoder (`unhashed`): any other is refused, if it is not in `PASSES`.
const READ: &[&str] = &[
    "AnalogControl.heading", "AnalogControl.throttle", "CollisionHitter.hitTypes[]", "ShipControlState[][]", "ShipExplodingComponent",
    "CloakComponent.areaCloak", "CloakComponent.canCloak", "CloakComponent.deactivatesWhenHit",
    "CloakComponent.dropsShieldsOnActivate", "CloakComponent.fasterFading", "CloakComponent.fuelPerSecond",
    "CloakComponent.hidesFromRadar", "CloakComponent.isCloak", "CloakComponent.rawModVal", "CloakComponent.shieldPerSecond",
    "CloakScannerComponent.hasScanner", "CloakScannerComponent.isCloakScanner", "CloakScannerComponent.rawModVal",
    "CloakScannerComponent.revealsOnRadar", "CloakScannerComponent.revealsOnScreen", "CloakScannerComponent.targetsCloaked",
    "CloakScannerComponent.targetsUntargetable",
    "CollisionVulnurability.vulnerableTo[]", "IffComponent.hasIff", "RepairComponent.hasRepairSystem",
    "TargetIndexComponent.index",
    "WeaponsComponent[][]", "WeaponsComponent[][].burstCount", "WeaponsComponent[][].exitIndex", "WeaponsComponent[][].lastFired",
    "WeaponsComponent[][].lastShot", "WeaponsComponent[][].reloadingBurst", "WeaponsComponent[][].wasFiring",
    "PlanetData.id", "PlanetData.gravity", "PlanetData.gate.kind", "PlanetData.gate.destinations[]", "PlanetData.gate.emergenceAngle",
    "PlanetData.flags.canLand", "PlanetData.flags.landOnlyIfDestroyed", "PlanetData.flags.isStation", "PlanetData.flags.uninhabited",
    "PlanetData.govt", "PlanetData.weapon.firesOnlyWhenProvoked", "PlanetData.minStatus", "PlanetData.spriteFrameSize[]",
    "PlanetData.domination.onDominate", "PlanetData.domination.onRelease",
];

/// The rest of TypeScript's components: other entities', the display's, the
/// client's, or a step's own. None is read from a ship here, and none may be on one.
/// (An unknown name is refused just so. This list is there to be complete:
/// ts_harness/refusal_names.mjs asks for each new component where it belongs.)
pub const REFUSED: &[&str] = &[
    "AnimationGraphic", "AnimationGraphicLoaded", "AppliedOutfitsComponent", "AsteroidData",
    "BlastComponent", "BlastDone", "BlastIgnoreComponent", "BlastRadiusComponent", "BreakupAwaitingExplosion",
    "CargoBox", "CargoReadoutTime", "DecoyTargetComponent", "DeltaComponent",
    "ExplosionData", "ExplosionState", "GateAnimation", "GuidanceComponent", "HitParticlesComponent",
    "HurtboxHullComponent", "PendingDeparture", "PendingEscortCargo", "PendingEscorts", "ProjectileBlastHull",
    "ProxFuseComponent", "RadarTime", "ReturnToQueueComponent", "SecondaryExplosion", "ShipControl",
    "ShipControlTick", "ShipDying", "ShipExplosion", "SingletonComponent",
    "Spaceport", "StellarAnimation", "SubCount", "SystemComponent", "TrailEmissionCheckedComponent",
    "TrailEmissionComponent", "TrailParticlesComponent",
];

/// Which entities may have what is excepted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Of {
    Pilots,
    /// Ships without a pilot.
    Others,
    World,
    /// (It is held, and is not what the engine goes by: only tests/known.rs asks for this.)
    SpawnTemplate,
    /// Any of the first three.
    All,
}

/// Whether `path`, its indices left out, is `of` or lies in it.
fn within(path: &str, of: &str) -> bool {
    path.strip_prefix(of).is_some_and(|rest| rest.is_empty() || rest.starts_with(['.', '[']))
}
/// Whether what is at `path` in an entity of the kind `whose` may stay unread.
fn passes(whose: Of, path: &str) -> bool {
    PASSES.iter().any(|(of, what, ..)| (*of == whose || *of == Of::All) && within(path, what))
}

/// A Stat (core/stat.ts) says its numbers twice.
pub const STATS: &[&str] = &["Shield", "Armor", "Fuel", "Ionization"];
/// `held` as the bundle has it: `wrapped<X>.wrappedVal` is `<x>`.
fn wrapped(mut held: Value, want: &Value) -> Value {
    for f in ["current", "max", "min", "recharge"] {
        let again = format!("wrapped{}{}", f[..1].to_uppercase(), &f[1..]);
        if !want[&again].is_null() {
            held[&again] = serde_json::json!({ "wrappedVal": held[f] });
        }
    }
    held
}

/// What a launch gives the fighter of a template, whose carrier the harness made: `bays::fire` gives each of the engine's own.
fn fired(name: &str) -> Option<Value> {
    Some(match name {
        "EscortCommand" => serde_json::json!({ "command": "formation" }),
        "FormationComponent" => serde_json::json!({ "leader": "carrier", "slot": 0, "joining": true }),
        "MultiplayerData" => serde_json::json!({ "owner": "sim" }),
        "Owner" => serde_json::json!({ "owner": "carrier" }),
        "ReturnWhenTargetRemoved" => true.into(),
        "Source" => "carrier".into(),
        _ => return None,
    })
}
/// What a ship does in its first step, or has done to it, and so is not what the engine makes of it as it comes, in the halves
/// that TS has stepped (`provided`). Nothing of those comes into a room; `check_stepped` compares the rest of them, and these the
/// digests of the scenes where such a ship comes: [what, why, a scene that fails if the engine does it wrong].
pub const STEPPED: &[(&str, &str, &str)] = &[
    ("BayFighterComponent.launchCoast", "a fighter's launch runs down (bays.rs)", "bay_launch_dock"),
    ("CloakActiveComponent", "an NPC's captain cloaks (ai2/cloak.rs)", "ai2_spawn_cloak"),
    ("FormationComponent.rcs", "a fighter's thrusters nudge it to its slot (formation.rs)", "bay_launch_dock"),
    ("JumpSequence", "an NPC with nowhere to go leaves (npc.rs)", "fleet_spawner"),
    ("MovementState", "it flies", "fleet_spawner"),
    ("NpcComponent", "its captain decides (npc.rs)", "fleet_spawner"),
    ("ProjectileFireTime", "when it came, by the room's clock (providers.rs)", "fleet_spawner"),
    ("WeaponsStateComponent[][].firing", "its captain fires, or a point defense gun does by itself (weapons.rs)", "fleet_spawner"),
];
/// Of a first step, what derive_check itself compares, value for value.
const COMPARED: &[&str] = &["MovementPhysics", "TargetComponent", "WeaponsComponent", "WeaponsStateComponent[][].target"];

/// What a provider gives a ship without it in its first step, and `derive::complete` does not.
fn first(name: &str) -> Option<Value> {
    Some(match name {
        "IsIonizedComponent" => false.into(),
        "PlanetTargetComponent" => serde_json::json!({}),
        "TargetIndexComponent" => serde_json::json!({ "index": -1 }),
        _ => return None,
    })
}
/// Those that the entity made of such a half does not hold: `check_stepped` sees to them.
const PROVIDED: &[&str] = &["CloakActiveComponent", "FoldState", "Ionization", "IonizationColorComponent", "IsIonizedComponent",
    "JumpSequence", "NpcComponent", "PlanetTargetComponent", "TargetIndexComponent", "VulnerableToPD"];

/// What `check` is asked of.
#[derive(Clone, Copy, PartialEq)]
enum Half {
    /// What comes into a room.
    Whole,
    /// A template's, held against what is read of it itself.
    Template { stepped: bool },
    /// The one after a step, held against what the engine makes.
    Stepped,
}

/// Whether the entity holds `name`, a component the digest does not hash;
/// None: the engine knows of no such component.
pub fn unhashed(name: &str, v: &View) -> Option<bool> {
    let status = v.status;
    Some(match name {
        "AnalogControl" => v.player.is_some_and(|p| p.analog.is_some()),
        "CollisionHitter" => v.c.is_some_and(|c| c.hit_types.is_some()),
        "ShipControlState" => v.player.is_some_and(|p| p.controls.is_some()),
        "ShipExplodingComponent" => v.c.is_some_and(|c| c.exploding.is_some()),
        "CloakComponent" => status.is_some_and(|s| s.cloak.is_some()),
        "CloakScannerComponent" => status.is_some_and(|s| s.cloak_scanner.is_some()),
        "CollisionVulnurability" => v.c.is_some_and(|c| c.vulnerable_to.is_some()),
        // (Of which hull; its pose is made anew in every step.)
        "HitboxHullComponent" => v.c.is_some_and(|c| c.hitbox.is_some()),
        "IffComponent" => status.is_some_and(|s| s.iff.is_some()),
        "RepairComponent" => status.is_some_and(|s| s.repair.is_some()),
        "ShipPhysicsComponent" => v.parts.is_some_and(|p| p.ship_physics.is_some()),
        "TargetIndexComponent" => v.player.is_some_and(|p| p.target_index.is_some()),
        "WeaponsComponent" => v.parts.is_some_and(|p| p.weapons_local.is_some()),
        _ => return None,
    })
}

/// What an encoder writes, as the bundle's JSON has it.
#[derive(Default)]
struct Said {
    /// The objects and lists that are not at their end: an object's next key, how many a list still lacks.
    open: Vec<(Value, String, u32)>,
    whole: Option<Value>,
}

impl Said {
    fn put(&mut self, v: Value) {
        let Some((of, key, left)) = self.open.last_mut() else { self.whole = Some(v); return };
        match of {
            Value::Array(a) => {
                a.push(v);
                *left -= 1;
                if *left == 0 {
                    let (list, ..) = self.open.pop().expect("a list");
                    self.put(list);
                }
            }
            Value::Object(o) => { o.insert(std::mem::take(key), v); }
            _ => unreachable!("only those two are opened"),
        }
    }
}

impl<'d> Sink<'d> for Said {
    fn obj(&mut self) { self.open.push((Value::Object(Default::default()), String::new(), 0)); }
    fn end(&mut self) {
        let (o, ..) = self.open.pop().expect("an object");
        self.put(o);
    }
    fn key(&mut self, k: &str) { self.open.last_mut().expect("an object").1 = k.to_string(); }
    fn num(&mut self, n: f64) {
        // (As the bundle writes what JSON has no number for: scene::special_num.)
        self.put(serde_json::Number::from_f64(n).map_or_else(|| Value::from(if n.is_nan() { "NaN" } else if n > 0.0 { "Infinity" } else { "-Infinity" }), Value::Number));
    }
    fn str(&mut self, s: &str) { self.put(s.into()); }
    fn str_parts(&mut self, parts: &[&str]) { self.put(parts.concat().into()); }
    fn boolean(&mut self, b: bool) { self.put(b.into()); }
    fn null(&mut self) { self.put(Value::Null); }
    fn undef(&mut self) { self.put(Value::Null); }
    fn arr(&mut self, len: u32) {
        match len {
            0 => self.put(Value::Array(vec![])),
            _ => self.open.push((Value::Array(vec![]), String::new(), len)),
        }
    }
}

/// Where the engine holds something else than the bundle's `want`, and `pass` does not excuse it: nothing may be lost, however
/// deep it lies, and nothing come of itself. `at`: the way there (`[]`: in a list).
fn unlike(held: &Value, want: &Value, at: &mut String, pass: &dyn Fn(&str) -> bool) -> Option<String> {
    let mut inner = |k: &[&str], held: &Value, want: &Value| {
        let n = at.len();
        k.iter().for_each(|k| at.push_str(k));
        let bad = if pass(at) { None } else { unlike(held, want, at, pass) };
        at.truncate(n);
        bad
    };
    match (held, want) {
        (Value::Object(h), Value::Object(w)) => {
            for (k, v) in w {
                if let Some(bad) = inner(&[".", k], h.get(k).unwrap_or(&Value::Null), v) {
                    return Some(bad);
                }
            }
            return h.iter().filter(|(k, v)| !v.is_null() && !w.contains_key(*k)).map(|(k, _)| format!("{at}.{k}, which the bundle has not")).next();
        }
        (Value::Array(h), Value::Array(w)) if h.len() == w.len() => return h.iter().zip(w).find_map(|(h, w)| inner(&["[]"], h, w)),
        (Value::Number(h), Value::Number(w)) if h.as_f64().map(f64::to_bits) == w.as_f64().map(f64::to_bits) => return None,
        _ if held == want && !held.is_number() => return None,
        _ => {}
    }
    Some(format!("{at} {want}, held as {held}"))
}

/// (`parse_ship_physics` refuses a field it does not know itself.)
/// The first field of `want` that is neither in `READ` nor excused.
fn unknown(want: &Value, at: &mut String, pass: &dyn Fn(&str) -> bool) -> Option<String> {
    if pass(at) || READ.contains(&at.as_str()) && !want.is_object() || within(at, "ShipPhysicsComponent") {
        return None;
    }
    let mut inner = |k: &[&str], v: &Value| {
        let n = at.len();
        k.iter().for_each(|k| at.push_str(k));
        let bad = unknown(v, at, pass);
        at.truncate(n);
        bad
    };
    match want {
        Value::Object(o) if !o.is_empty() => o.iter().find_map(|(k, v)| inner(&[".", k], v)),
        Value::Array(a) => a.iter().find_map(|v| inner(&["[]"], v)),
        // (What has fields that are read, and is not there.)
        Value::Null if READ.iter().any(|r| within(r, at)) => None,
        _ => Some(format!("{at} {want}")),
    }
}

/// Refuses, by its name, the first component of `comps` that `v`, the entity
/// loaded from them, neither holds nor may do without.
fn check(v: &View, comps: &Value, who: &str, half: Half) -> Result<(), String> {
    let o = comps.as_object().ok_or_else(|| format!("{}: components", who))?;
    let whose = match v.c {
        Some(c) if c.kind == Kind::World => Of::World,
        _ if o.contains_key("ControlledBy") => Of::Pilots,
        _ => Of::Others,
    };
    let bad = |k: &str, why: &str| Err(format!("unsupported: {} has {}{}", who, k, why));
    let pass = |at: &str| passes(whose, at) || half == Half::Stepped && (COMPARED.iter().any(|c| within(at, c)) || STEPPED.iter().any(|s| within(at, s.0)));
    let fighter = half != Half::Whole && o.contains_key("BayFighterComponent");
    let flies = v.c.is_some_and(|c| matches!(c.kind, Kind::Projectile | Kind::Beam | Kind::Blast));
    for (k, value) in o {
        if half == (Half::Template { stepped: true }) && (PROVIDED.contains(&k.as_str()) || fighter && fired(k).is_some()) || pass(k) && !(k == "HitboxHullComponent" && unhashed(k, v) != Some(true)) {
            continue;
        }
        // What it says that lies in data: the data's own, which is what the engine reads.
        let (whose_data, sheet) = match (o.get("Ship"), o.get("PlanetData"), o.get("AsteroidData")) {
            (Some(s), ..) => (s["id"].as_str().map(|id| &v.data.game_data["Ship"][id]), "animation"),
            (_, Some(planet), _) => (Some(planet), "animation"),
            (.., Some(rock)) => (Some(rock), if o.contains_key("Debris") { "debrisAnimation" } else { "animation" }),
            _ => (None, ""),
        };
        let bad_at = match (k.as_str(), COMPONENTS.binary_search(&k.as_str())) {
            (name, _) if flies && in_flight::HELD.contains(&name) => match in_flight::held(name, v, value) {
                Some(held) => unlike(&held, value, &mut k.clone(), &pass),
                None => return bad(k, ", which is not read there"),
            },
            // (Compared with `BayInfo::fighter`.)
            ("BayFighterComponent", _) if fighter && half != Half::Stepped => None,
            ("BayFighterComponent", _) if fighter => unlike(&crate::derive_check::fighter_a_step_on(v.data, value["bayWeaponId"].as_str().unwrap_or("")), value, &mut k.clone(), &pass),
            (k, _) if fighter && fired(k).is_some() => unlike(&fired(k).expect("just seen"), value, &mut k.into(), &pass),
            ("ShipData", _) if whose_data == Some(value) => None,
            ("AnimationComponent", _) if whose_data.map(|d| &d[sheet]) == Some(value) => None,
            // (`{owner, id}`, as a baseline has it of what is no ship.)
            ("AnimationComponent", Ok(at)) if whose == Of::World && value.get("owner").is_some() => {
                let mut s = Said::default();
                encoders::<Said>()[at](v, &mut s);
                unlike(&s.whole.unwrap_or_default(), value, &mut k.clone(), &pass)
            }
            // (Another shïp's, which the loader has looked up: `EscortState::look`.)
            ("AnimationComponent", _) if v.escort.is_some_and(|s| s.look.is_some()) => None,
            ("ShipData" | "AnimationComponent", _) => return bad(k, " that is not its shïp's, its spöb's or its röid's"),
            // (A ship that a record brings can have one: `{id}`, as its codec sends it.)
            ("PlanetData", _) if whose != Of::World => return bad(k, ", which no ship may have"),
            ("PlanetData", _) => unknown(value, &mut k.clone(), &pass),
            ("AsteroidData", _) => match rock(v.data, value) {
                // (Its picture is compared as the AnimationComponent.)
                Some(held) => unlike(&held, value, &mut k.clone(), &|at| pass(at) || at == "AsteroidData.animation" && o.contains_key("AnimationComponent")),
                None => return bad(k, " of no röid of the bundle"),
            },
            // (combat/asteroid_plugin.ts makeAsteroid.)
            ("DecoyTargetComponent", _) if o.contains_key("Asteroid") => unlike(&serde_json::json!({ "weight": 1 }), value, &mut k.clone(), &pass),
            ("CollisionVulnurability", _) if o.contains_key("Asteroid") => unlike(&serde_json::json!({ "vulnerableTo": ["normal"] }), value, &mut k.clone(), &pass),
            // (... makeDebris. Its hull is a circle of one size for all, where the box is.)
            ("CollisionHitter", _) if o.contains_key("Debris") => unlike(&serde_json::json!({ "hitTypes": ["debris"] }), value, &mut k.clone(), &pass),
            ("HurtboxHullComponent", _) if o.contains_key("Debris") => None,
            ("SingletonComponent", _) if whose == Of::World && *value == Value::Bool(true) => None,
            (_, Err(_)) => match unhashed(k, v) {
                // combat/target_plugin.ts: only ChooseTargetSystem changes it, of a ship that has ControlledBy.
                Some(_) if k == "TargetIndexComponent" && whose == Of::Others => unlike(&serde_json::json!({ "index": -1 }), value, &mut k.clone(), &pass),
                Some(true) => unknown(value, &mut k.clone(), &pass),
                Some(false) if half == Half::Stepped && first(k).as_ref() == Some(value) => None,
                Some(false) => return bad(k, ", which is not read there"),
                None if REFUSED.contains(&k.as_str()) => return bad(k, ", a component the engine does not support"),
                None => return bad(k, ", a component the engine does not know"),
            },
            (_, Ok(at)) => {
                let mut s = Said::default();
                if !encoders::<Said>()[at](v, &mut s) {
                    if half == Half::Stepped && first(k).as_ref() == Some(value) {
                        continue;
                    }
                    return bad(k, ", which is not read there");
                }
                let held = s.whole.expect("an encoder writes one value");
                // (How much of it a step makes derive_check compares.)
                let held = if half == Half::Stepped && STATS.contains(&k.as_str()) {
                    let mut held = held;
                    held["current"] = value["current"].clone();
                    held
                } else {
                    held
                };
                match k.as_str() {
                    // (A marker, which has no value: `true` in a bundle.)
                    _ if held.is_null() && *value == Value::Bool(true) => None,
                    stat if STATS.contains(&stat) => unlike(&wrapped(held, value), value, &mut "Stat".into(), &pass),
                    // (`SpawnTemplate::hulk`.)
                    "DisabledComponent" if half != Half::Whole && value["hulk"] == true => {
                        let mut value = value.clone();
                        value.as_object_mut().expect("it has a field").remove("hulk");
                        unlike(&held, &value, &mut k.clone(), &pass)
                    }
                    _ => unlike(&held, value, &mut k.clone(), &pass),
                }
            }
        };
        if let Some(at) = bad_at {
            return bad(k, &format!(": {at}, which is not read there"));
        }
    }
    Ok(())
}

/// The röid of an AsteroidData as `encounters.asteroids` has it, which is what is read.
fn rock(data: &Data, said: &Value) -> Option<Value> {
    let d = &data.encounters;
    let a = d.asteroids.iter().find(|a| Some(a.id.as_str()) == said["id"].as_str())?;
    // (Real röids have one without a yield, or the other way round: then nothing comes of it. Its `id` is the picture's own.)
    if a.has_debris != (!said["debrisAnimation"].is_null() && !said["yieldType"].is_null()) {
        return None;
    }
    let yields = a.yield_key.map(|k| data.cargo_keys[k].to_string());
    let fragments: Vec<&str> = a.fragments.iter().map(|&f| d.asteroids[f as usize].id.as_str()).collect();
    Some(serde_json::json!({ "id": a.id, "name": data.travel.names[a.name as usize], "strength": a.strength, "frameRate": a.frame_rate,
        "mass": a.mass, "fragments": fragments, "fragmentCount": a.fragment_count, "yieldType": yields, "yieldQuantity": a.yield_quantity }))
}

/// `check` of entity `uuid` of `w`.
pub(crate) fn check_entity(w: &World, data: &Data, uuid: Uuid, comps: &Value, who: &str) -> Result<(), String> {
    let c = &w.get(uuid).ok_or_else(|| format!("{}: not loaded", who))?.c;
    crate::scene::check_names_said(&data.format_uuid(uuid), comps, who)?;
    check(&View { uuid: Some(uuid), ..View::entity(w, data, c) }, comps, who, Half::Whole)
}

/// Whether `w`'s first ship, which the engine completed, is what TS has of it a step later, but for `STEPPED`.
pub(crate) fn check_stepped(w: &World, data: &Data, comps: &Value, who: &str) -> Result<(), String> {
    check(&View { uuid: Some(w.entities[0].uuid), ..View::entity(w, data, &w.entities[0].c) }, comps, who, Half::Stepped)
}

/// Every entity of the bundle `b`, loaded as `room`.
pub(crate) fn check_ships(b: &Value, room: &World, data: &Data, wrong: &mut Vec<String>) -> Result<(), String> {
    let name = |e: &Value| e["uuid"].as_str().unwrap_or("").to_string();
    for e in [&b["genesis"]["entities"], &b["flying"]].into_iter().filter_map(Value::as_array).flatten() {
        wrong.extend(check_entity(room, data, data.named(&name(e)), &e["components"], &format!("entity {}", name(e))).err());
    }
    for e in b["statics"].as_array().into_iter().flatten() {
        wrong.extend(check_entity(room, data, data.named(&name(e)), &e["components"], &format!("world entity {}", name(e))).err());
    }
    crate::baseline::end(wrong)
}

/// One of a template's two ships, `c` and `parts` in `data`'s pools, with the
/// capabilities `status`.
pub(crate) fn check_template(c: &Components, parts: &ShipParts, status: &ShipStatus, data: &Data, comps: &Value,
    who: &str, stepped: bool) -> Result<(), String> {
    let v = View { data, c: Some(c), parts: Some(parts), spill: &data.spill, world: None, status: Some(status),
        extra: None, travel: None, world_entity: None, npc_extra: None, escort: None, player: None, fleet: None,
        mission: None, aggression: &[], haggles: &[], uuid: None, pilots: &[], st: None };
    check(&v, comps, who, Half::Template { stepped })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (What the digest hashes a later step can tell.)
    #[test]
    fn nothing_hashed_is_excepted() {
        for (of, what, why, fails) in PASSES {
            assert!((COMPONENTS.binary_search(what).is_err() || *of == Of::SpawnTemplate) && !why.is_empty() && !fails.is_empty(), "{what}");
        }
    }
}
