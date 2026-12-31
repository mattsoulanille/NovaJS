//! The travel stage (wave 2, travel track): the world's own entities
//! (planets, the singleton, the npc spawner) live in the World as
//! `Kind::World` entities with a `WorldEntityState` group, and an NPC's
//! departure jump, the arrival brake and gravity live in `TravelState`.
//!
//! Ported TS (packages/nova/src/nova_plugin/travel/): see the README's
//! "Travel stage" section for the system list and the refused branches.

use crate::flags::Flags;
use serde_json::Value;

use crate::components::{Components, Kind, MovementType};
use crate::data::Data;
use crate::digest::View;
use crate::groups::{Group, TravelState, WorldEntityState};
use crate::spill::Owns;
use crate::math::{Angle, Vec2, wrap_nearest_delta};
use crate::systems::combat;
use crate::world::{Uuid, World};
use detmath as m;

// ------------------------------------------------------------ state

/// TS `PlanetTargetComponent` (planet_plugin.ts): `{target?}` with the
/// partial `cleared`/`clearedUntil`/`requested` keys. Only the provider's
/// value (`{target: undefined}`, hashed `{}`) occurs: nothing in the slice
/// targets a planet (player control).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PlanetTarget;

/// TS JumpState stage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum JumpStage {
    Stopping,
    Aligning,
    Spinup,
    Accelerating,
    Arriving,
}

impl JumpStage {
    pub fn as_str(self) -> &'static str {
        match self {
            JumpStage::Stopping => "stopping",
            JumpStage::Aligning => "aligning",
            JumpStage::Spinup => "spinup",
            JumpStage::Accelerating => "accelerating",
            JumpStage::Arriving => "arriving",
        }
    }
    pub(crate) fn parse(v: &Value) -> Option<JumpStage> {
        use JumpStage::*;
        [Stopping, Aligning, Spinup, Accelerating, Arriving].into_iter().find(|s| Some(s.as_str()) == v.as_str())
    }
}

/// TS `JumpComponent` ('JumpSequence', jump_state.ts) : an NPC's
/// departure (`vanish`), a player's jump or a follower's. `via` (a player's
/// alone): `PlayerState::jump_via`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Jump {
    pub stage: JumpStage,
    pub direction: f64,
    pub stage_start: Option<f64>,
    pub brake: Option<f64>,
    // ---- player track
    /// The system it leads to (`GameTables::systems`); None: it vanishes
    /// (`vanish: true`, `to: ''`).
    pub to: Option<u16>,
    /// The leader it jumps with.
    pub follows: Option<Uuid>,
    /// When the fixed clock says it departs (never set while vanishing).
    pub depart_at: Option<f64>,
    pub double_speed: bool,
}

/// TS `ArrivalBrakeComponent` ('ArrivalBrake', arrival_brake.ts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ArrivalBrake {
    pub from_speed: f64,
    pub remaining_ms: f64,
}

/// TS `RoomRules` (core/room_rules.ts): each rule as whether it is
/// 'original' (else 'novajs'; for `massTrick`, 'prevent').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoomRules {
    pub limits_original: bool,
    pub wormholes_original: bool,
    pub point_defense_original: bool,
    pub mass_trick_original: bool,
}

impl Default for RoomRules {
    fn default() -> RoomRules {
        RoomRules::DEFAULT
    }
}

impl RoomRules {
    /// What a rule says when it is not 'original'.
    pub const OTHER: &'static str = "novajs";
    pub const OTHER_MASS_TRICK: &'static str = "prevent";
    /// `DEFAULT_ROOM_RULES`.
    pub const DEFAULT: RoomRules = RoomRules { limits_original: false, wormholes_original: false, point_defense_original: false, mass_trick_original: true };

    pub(crate) fn parse(v: &Value) -> Result<RoomRules, String> {
        for k in v.as_object().ok_or("RoomRules")?.keys() {
            if !matches!(k.as_str(), "limits" | "wormholes" | "pointDefense" | "massTrick") {
                return Err(format!("unsupported: RoomRules.{}", k));
            }
        }
        let rule = |key: &str, other: &str| match v[key].as_str() {
            Some("original") => Ok(true),
            Some(s) if s == other => Ok(false),
            _ => Err(format!("unsupported: RoomRules.{} is {}", key, v[key])),
        };
        Ok(RoomRules {
            limits_original: rule("limits", Self::OTHER)?,
            wormholes_original: rule("wormholes", Self::OTHER)?,
            point_defense_original: rule("pointDefense", Self::OTHER)?,
            mass_trick_original: rule("massTrick", Self::OTHER_MASS_TRICK)?,
        })
    }
}

// ------------------------------------------------------------ data

/// One spöb the scene's system holds (a planet entity's game data).
#[derive(Debug, Clone, Default)]
pub struct PlanetInfo {
    pub id: String,
    /// PlanetData.gravity (GravitySystem: a well when non-zero).
    pub gravity: f64,
    /// npc_hypergate.ts isWorkingHypergate: a hypergate, landable, with
    /// destinations.
    pub working_gate: bool,
    /// PlanetData.gate.emergenceAngle (degrees; None: null).
    pub emergence_angle: Option<f64>,
    // ---- ai2 stage
    /// core/landable.ts `landable`.
    pub landable: bool,
    /// PlanetData.gate is set / is a wormhole.
    pub gate: bool,
    pub wormhole: bool,
    /// PlanetData.govt: its id (None: null), and its index in `Data::govts`
    /// (None: unknown too; crate::systems::ai2::finish_load).
    pub govt_id: Option<String>,
    pub govt: Option<u16>,
    /// PlanetData.weapon (an armed stellar): `firesOnlyWhenProvoked`.
    pub fires_only_when_provoked: bool,
}

/// The ShipPhysicsComponent fields the travel stage reads (`ship_phys`:
/// the ship's live ShipPhysics, ShipParts::ship_physics, which the ship
/// track keeps re-derived from its outfits).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ShipPhys {
    pub speed: f64,
    pub acceleration: f64,
    /// Raw (ShipPhysics.turnRate, rad/s).
    pub turn_rate: f64,
    pub inertialess: bool,
    pub can_jump_without_slowing: bool,
    pub ignores_gravity: bool,
    pub jump_speed_mult: Option<f64>,
    /// (player track)
    pub afterburner: f64,
}

/// The travel track's static data (`Data::travel`).
#[derive(Debug, Default)]
pub struct TravelData {
    /// Planets by `WorldEntityState::planet`.
    pub planets: Vec<PlanetInfo>,
    /// The npc spawner's tables and templates (crate::systems::spawn).
    pub spawn: Option<crate::systems::spawn::SpawnData>,
    /// World-entity names and other strings (`WorldEntityState::name`,
    /// `multiplayer_owner`).
    pub names: Vec<String>,
}

impl TravelData {
    pub(crate) fn name_index(&mut self, s: &str) -> u16 {
        if let Some(i) = self.names.iter().position(|n| n == s) {
            return i as u16;
        }
        self.names.push(s.to_string());
        (self.names.len() - 1) as u16
    }

    /// The spöb's index; `pd` (its PlanetData value) sets its data.
    fn planet_index(&mut self, id: &str, pd: Option<&Value>) -> Result<u16, String> {
        let i = match self.planets.iter().position(|p| p.id == id) {
            Some(i) => i,
            None => {
                self.planets.push(PlanetInfo { id: id.to_string(), ..Default::default() });
                self.planets.len() - 1
            }
        };
        if let Some(pd) = pd {
            let p = &mut self.planets[i];
            p.gravity = match &pd["gravity"] {
                Value::Number(n) => n.as_f64().unwrap(),
                Value::Null => 0.0,
                other => return Err(format!("PlanetData {}: gravity {} is not a number", id, other)),
            };
            let gate = &pd["gate"];
            let landable = pd["flags"]["canLand"].as_bool() == Some(true)
                && pd["flags"]["landOnlyIfDestroyed"].as_bool() != Some(true);
            p.working_gate = gate["kind"].as_str() == Some("hypergate") && landable
                && gate["destinations"].as_array().is_some_and(|d| !d.is_empty());
            p.emergence_angle = gate["emergenceAngle"].as_f64();
            p.landable = landable;
            p.gate = !gate.is_null();
            p.wormhole = gate["kind"].as_str() == Some("wormhole");
            p.govt_id = pd["govt"].as_str().map(str::to_string);
            p.fires_only_when_provoked = pd["weapon"]["firesOnlyWhenProvoked"].as_bool() == Some(true);
        }
        Ok(i as u16)
    }
}

/// Genesis components the travel stage does not port (player-driven
/// travel; see the README's "Travel stage").
pub const UNSUPPORTED_GENESIS_TRAVEL: &[&str] = &[
    "HyperspaceArrival", "PendingMissionJump", "FoldState",
    "Boarding", "Boarded", "GateArrival",
];

/// Unregistered (never hashed) components on world entities that no
/// system of the slice reads: the singleton's marker (nova_ecs world.ts).
const WORLD_UNHASHED: &[&str] = &[];

/// What each of the room's own things is known by. TS never makes one that is two of them, and the systems here would take it for either.
const THINGS: [&str; 9] = ["SingletonComponent", "Planet", "AsteroidField", "Asteroid", "Debris", "NpcSpawner", "ReinforcementCall", "RoomRules", "RoomSpeed"];

/// That the entity `uuid` is no more than one of them.
pub(crate) fn one_thing(uuid: &str, comps: &serde_json::Map<String, Value>) -> Result<(), String> {
    let is: Vec<&str> = THINGS.into_iter().filter(|k| comps.contains_key(*k)).collect();
    if is.len() > 1 {
        return Err(format!("unsupported: world entity {uuid} has {}: it is one thing or the other", is.join(" and ")));
    }
    Ok(())
}

// ------------------------------------------------------------ loading

/// One of the room's own things, `s` {uuid, name, components}.
#[allow(clippy::type_complexity)]
fn load_world_entity(s: &Value, b: &Value, w: &mut World, data: &mut Data)
    -> Result<(Uuid, Components, WorldEntityState, Option<crate::components::ShipParts>), String> {
    let uuid_s = s["uuid"].as_str().ok_or("statics: uuid")?;
    if !uuid_s.is_ascii() {
        return Err(format!("entity uuid {:?} is not ASCII (Data::uuid_cmp orders bytes, the TS \
            orders UTF-16 code units)", uuid_s));
    }
    let uuid = data.intern(uuid_s);
    let mut c = Components::new(Kind::World);
    let mut g = WorldEntityState::EMPTY;
    let name = s["name"].as_str().ok_or_else(|| format!("world entity {} has no name", uuid_s))?;
    g.name = Some(data.travel.name_index(name));
    let comps = s["components"].as_object().ok_or("statics: components")?;
    one_thing(uuid_s, comps)?;
    let (mut anim, mut armed) = (false, false);
    for (cname, v) in comps {
        // The encounters stage's world components (asteroids, ...).
        if crate::systems::encounters::parse_world_component(cname, v, comps, uuid_s, &mut c, &mut g, &mut w.world_entity.spill, data)? {
            continue;
        }
        match cname.as_str() {
            "MovementState" => c.movement = Some(crate::scene::parse_movement_state(v)?),
            "ProjectileFireTime" => c.create_time = Some(v.as_f64().ok_or("static ProjectileFireTime")?),
            "Planet" => {
                let id = v["id"].as_str().ok_or("Planet.id")?;
                g.planet = Some(data.travel.planet_index(id, None)?);
            }
            "PlanetData" => {
                let id = v["id"].as_str().ok_or("PlanetData.id")?;
                g.planet_data = Some(data.travel.planet_index(id, Some(v))?);
            }
            "MultiplayerData" => {
                let o = v["owner"].as_str().ok_or("MultiplayerData.owner")?;
                g.multiplayer_owner = Some(data.travel.name_index(o));
            }
            "SingletonComponent" => g.singleton = Some(true),
            // PlanetAnimationProvider's: the planet's own spöb animation
            // (hashed by reference, {owner: 'planet', id}). The first step gives it (`planet_providers`).
            "AnimationComponent" => anim = true,
            "NpcSpawner" => {
                g.npc_spawner = Some(crate::systems::spawn::parse_spawner(v, b, uuid_s, data)?);
            }
            "RoomRules" => g.room_rules = Some(RoomRules::parse(v)?),
            "RoomSpeed" if data.stage.has_player() => {
                if uuid_s != crate::systems::player::nav::ROOM_SPEED {
                    return Err(format!("unsupported: world entity {uuid_s} has RoomSpeed, which only {:?} has", crate::systems::player::nav::ROOM_SPEED));
                }
                g.room_speed = Some(crate::systems::player::nav::parse_speed(v)?);
            }
            "WormholeWindow" if data.stage.has_player() =>
                g.wormhole_window = Some(crate::systems::player::nav::parse_window(v, comps, data).map_err(|why| format!("{uuid_s}: {why}"))?),
            // An armed stellar's (ai2 stage).
            "WeaponsStateComponent" | "WeaponsComponent" if data.stage.has_ai2() => armed = true,
            crate::systems::missions::OFFER_SPENT if data.stage.has_missions() => {} // (`load_world_entities`)
            n if WORLD_UNHASHED.contains(&n) => {}
            other => return Err(format!("unsupported: world entity {} has component {}, \
                which none of the room's own things is loaded with", uuid_s, other)),
        }
    }
    if anim {
        g.planet_animation = Some(g.planet_data.ok_or_else(|| format!("{}: an AnimationComponent \
            without PlanetData", uuid_s))?);
    }
    // A planet's Planet and PlanetData name the same spöb (the
    // PlanetData gravity is parsed from the PlanetData value).
    if let (Some(p), Some(pd)) = (g.planet, g.planet_data) {
        if p != pd {
            return Err(format!("{}: Planet and PlanetData name different spöbs", uuid_s));
        }
    }
    let parts = if armed {
        Some(crate::systems::ai2::stellar::load_weapon(comps, uuid_s, uuid, g.planet, data)?)
    } else {
        None
    };
    // (TS makes none without: `makePlanet`, `makeAsteroid`, `makeDebris`; and a joiner looks the first up himself. The step would stop at the one, and show a picture of the others that TS has not.)
    if g.planet.is_some() && g.planet_data.is_none() {
        return Err(format!("{uuid_s}: a Planet without PlanetData"));
    }
    if (g.asteroid.is_some() || g.debris.is_some()) && !comps.contains_key("AnimationComponent") {
        return Err(format!("{uuid_s}: a rock without AnimationComponent"));
    }
    Ok((uuid, c, g, parts))
}

/// Inserts the bundle's `statics` (TS entities the trace schema does not
/// cover: planets, the singleton, the npc spawner) as live `Kind::World`
/// entities, then puts every entity in TS `world.entities` order (bundle
/// `order`; without it, the statics first, as makeSystem inserts them).
pub fn load_world_entities(b: &Value, w: &mut World, data: &mut Data, wrong: &mut Vec<String>) -> Result<(), String> {
    let Some(arr) = b.get("statics") else {
        return Err("bundle has no `statics` (re-run ts_harness/run_scene.mjs)".into());
    };
    // (First, for one of the two may not be here yet: so a room has the same numbers for its names, whether it was loaded before or after that one came. `player::nav::load`.)
    for name in [crate::systems::player::nav::ROOM_RULES, crate::systems::player::nav::ROOM_SPEED] {
        data.travel.name_index(name);
    }
    let mut statics = Vec::new();
    for s in arr.as_array().ok_or("statics: expected an array")? {
        match load_world_entity(s, b, w, data) {
            Ok(e) => statics.push((e, &s["components"])),
            Err(why) => wrong.push(why),
        }
    }
    // (What follows is asked of the room as a whole.)
    crate::baseline::end(wrong)?;
    if data.stage.has_travel() { // combat-track hook: combat2 is travel plus combat
        load_genesis_travel(b["genesis"]["entities"].as_array().ok_or("genesis.entities")?, w, data)?;
    }
    let n_genesis = w.entities.len();
    for ((uuid, c, g, parts), comps) in statics {
        if w.index_of(uuid).is_some() {
            return Err(format!("statics: two entities of the uuid {}", data.format_uuid(uuid)));
        }
        let i = w.insert(uuid, c);
        if !g.equal(&w.world_entity.spill, &WorldEntityState::EMPTY, &w.world_entity.spill) {
            *w.group_or_insert::<WorldEntityState>(i) = g;
        }
        if let Some(p) = parts {
            let own = p.moved(&mut data.spill, &mut w.ship_parts.spill);
            *w.group_or_insert::<crate::components::ShipParts>(i) = own;
        }
        crate::systems::missions::mark_loaded(w, i, comps, data)?;
    }
    // TS world.entities order.
    let order: Vec<Uuid> = match b.get("order") {
        Some(o) => {
            let mut v = Vec::new();
            for u in o.as_array().ok_or("order: expected an array")? {
                let s = u.as_str().ok_or("order: uuid")?;
                v.push(data.parse_uuid(s).ok_or_else(|| format!("order: unknown uuid {:?}", s))?);
            }
            v
        }
        None => w.entities[n_genesis..].iter().chain(w.entities[..n_genesis].iter()).map(|e| e.uuid).collect(),
    };
    if order.len() != w.entities.len() {
        return Err(format!("order: {} uuids for {} entities", order.len(), w.entities.len()));
    }
    let mut ents = std::mem::take(&mut w.entities);
    let mut out = Vec::with_capacity(ents.len());
    for (k, u) in order.iter().enumerate() {
        let j = ents.iter().position(|e| e.uuid == *u).ok_or_else(|| format!("order: {:?} twice", u))?;
        let mut e = ents.swap_remove(j);
        e.insertion_order = k as u64;
        out.push(e);
    }
    w.entities = out;
    w.next_insertion = w.entities.len() as u64;
    w.reindex();
    Ok(())
}

/// The TS `entity.name` of a world entity (hashWorld mixes it).
pub fn world_entity_name<'d>(v: &View<'_, 'd>) -> Option<[&'d str; 2]> {
    let g = v.world_entity?;
    g.name.map(|n| [v.data.travel.names[n as usize].as_str(), ""])
}

/// Parses a genesis JumpSequence: a vanishing departure only.
pub(crate) fn parse_jump(j: &Value, name: &str) -> Result<Jump, String> {
    for k in j.as_object().ok_or("JumpSequence")?.keys() {
        if !matches!(k.as_str(), "stage" | "direction" | "to" | "vanish" | "stageStart" | "brake") {
            return Err(format!("unsupported in the travel stage: {} has JumpSequence.{} (a player's \
                or follower's jump)", name, k));
        }
    }
    if j["vanish"].as_bool() != Some(true) || j["to"].as_str() != Some("") {
        return Err(format!("unsupported in the travel stage: {} has a non-vanishing jump", name));
    }
    let stage = match j["stage"].as_str() {
        Some("stopping") => JumpStage::Stopping,
        Some("aligning") => JumpStage::Aligning,
        Some("spinup") => JumpStage::Spinup,
        Some("accelerating") => JumpStage::Accelerating,
        other => return Err(format!("{}: JumpSequence stage {:?}", name, other)),
    };
    Ok(Jump {
        stage,
        direction: j["direction"].as_f64().ok_or("JumpSequence.direction")?,
        stage_start: j["stageStart"].as_f64(),
        brake: j["brake"].as_f64(),
        to: None,
        follows: None,
        depart_at: None,
        double_speed: false,
    })
}

impl ShipPhys {
    /// The travel fields of a ShipPhysicsComponent (every key is present:
    /// crate::systems::ship::parse_ship_physics).
    pub fn of(sp: &crate::components::ShipPhysics) -> ShipPhys {
        use crate::components::phys;
        ShipPhys {
            speed: sp.speed(),
            acceleration: sp.acceleration(),
            turn_rate: sp.turn_rate(),
            inertialess: sp.inertialess(),
            can_jump_without_slowing: sp.flag[phys::CAN_JUMP_WITHOUT_SLOWING],
            ignores_gravity: sp.flag[phys::IGNORES_GRAVITY],
            jump_speed_mult: Some(sp.num[phys::JUMP_SPEED_MULT]),
            afterburner: sp.afterburner(),
        }
    }
}

/// A ship's live ShipPhysics (ShipParts::ship_physics), as `ShipPhys`.
pub fn ship_phys(w: &World, c: &Components) -> Option<ShipPhys> {
    w.parts(c).and_then(|p| p.ship_physics.as_ref()).map(ShipPhys::of)
}

/// The travel components of the genesis ships (travel stage):
/// PlanetTargetComponent, ArrivalBrake; every ship must hold a
/// ShipPhysicsComponent (parsed into its ShipParts by the ship track).
pub(crate) fn load_genesis_travel(genesis: &[Value], w: &mut World, data: &mut Data) -> Result<(), String> {
    for ent in genesis {
        let name = ent["uuid"].as_str().unwrap_or("");
        let i = w.index_of(data.named(name)).ok_or("genesis entity")?;
        load_genesis_travel_of(&ent["components"], name, i, w, data)?;
    }
    Ok(())
}

/// `load_genesis_travel` of entity `i`, a ship with `comps`.
pub(crate) fn load_genesis_travel_of(comps: &Value, name: &str, i: usize, w: &mut World, data: &mut Data) -> Result<(), String> {
    // scene.rs checks only UNSUPPORTED_GENESIS_TRAVEL for this stage:
    // the ai stage's refusals still hold, but for the two the travel
    // stage handles (a JumpSequence, an uncharged Ionization; below).
    for n in crate::systems::npc::UNSUPPORTED_GENESIS_AI {
        if data.stage == crate::data::Stage::Travel && !matches!(*n, "JumpSequence" | "Ionization") && comps.get(*n).is_some() { // combat-track hook
            return Err(format!("unsupported in the travel stage: entity {} has {} \
                (its systems are not in the slice)", name, n));
        }
    }
    if w.entities[i].c.ship.is_some() && ship_phys(w, &w.entities[i].c).is_none() {
        return Err(format!("unsupported in the travel stage: ship {} has no ShipPhysicsComponent", name));
    }
    if let Some(ion) = comps.get("Ionization") {
        if data.stage == crate::data::Stage::Travel && ion["current"].as_f64().unwrap_or(0.0) > 0.0 { // combat-track hook
            return Err(format!("unsupported in the travel stage: {} is ionized (ionSlowdown in \
                EffectiveMovementPhysics is not ported)", name));
        }
    }
    if let Some(pt) = comps.get("PlanetTargetComponent") {
        // (a player's: player::nav::load_genesis)
        if comps.get("ControlledBy").is_none() && pt.as_object().is_none_or(|o| o.values().any(|v| !v.is_null())) {
            return Err(format!("unsupported in the travel stage: {} has a planet target {} \
                (player control)", name, pt));
        }
        // (Also `{}`: a pilot who comes in with one may press `land` before PlanetTargetProvider runs.)
        w.group_or_insert::<TravelState>(i).planet_target = Some(PlanetTarget);
    }
    crate::systems::encounters::parse_genesis_ship(w, i, comps, name, data)?;
    if let (Some(b), false) = (comps.get("Booty"), data.stage.has_encounters() && comps.get("PersComponent").is_some()) {
        if b.as_object().is_none_or(|o| o.len() != 1 || !o.contains_key("flags")) {
            return Err(format!("unsupported in the travel stage: {} has Booty {} (a përs's)", name, b));
        }
        w.group_or_insert::<TravelState>(i).booty_flags = Some(b["flags"].as_f64().ok_or("Booty.flags")?);
    }
    // (one that leads somewhere: player::nav::load_genesis)
    if let Some(j) = comps.get("JumpSequence").filter(|j| !(data.stage.has_player() && j["vanish"] != true)) {
        w.group_or_insert::<TravelState>(i).jump = Some(parse_jump(j, name)?);
    }
    if let Some(ab) = comps.get("ArrivalBrake") {
        w.group_or_insert::<TravelState>(i).arrival_brake = Some(ArrivalBrake {
            from_speed: ab["fromSpeed"].as_f64().ok_or("ArrivalBrake.fromSpeed")?,
            remaining_ms: ab["remainingMs"].as_f64().ok_or("ArrivalBrake.remainingMs")?,
        });
    }
    Ok(())
}

// ------------------------------------------------------------ step

/// One tick of the travel stage: the ai stage's systems with the travel
/// systems at their TS positions (`SYSTEM_ORDER_TRAVEL`).
pub fn step_travel(w: &mut World, data: &Data) {
    use crate::systems::*;
    sys!("time_system", time::time_system(w));
    // CreateTimeProvider, the spawned ships' providers ...
    // ShipTaretComponentProvider, fused.
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    sys!("weapons_system", weapons::weapons_system(w, data));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    // HitboxProvider, ShieldRecharge, ArmorRecharge, fused.
    sys!("hitbox_health_block", combat::hitbox_health_block(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    // NpcDecisionSystem, NpcSteeringSystem, NpcFireControlSystem, fused.
    sys!("npc_block", npc::npc_block(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    sys!("ship_disable_system", combat::ship_disable_system(w, data));
    sys!("jump_disable_cancel_system", jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    // JumpSequenceSystem, EffectiveMovementPhysics, GravitySystem, DisabledMovementSystem, fused.
    sys!("travel_block", travel_block(w, data, false));
    // MovementSystem, ProjectileHurtboxProvider, UpdateHitboxHullSystem,
    // UpdateHurtboxHullSystem, fused.
    sys!("movement_and_hulls", combat::movement_and_hulls(w, data));
    sys!("update_rest_hulls", combat::update_rest_hulls(w));
    sys!("collision_system", combat::collision_system(w, data));
    sys!("projectile_proximity_fuse_system", combat::projectile_proximity_fuse_system(w, data));
}

// ------------------------------------------------------------ planet providers

/// TS `PlanetTargetProvider` (planet_plugin.ts): `{target: undefined}` for
/// every Ship lacking a PlanetTargetComponent.
pub fn planet_target_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        planet_target_at(w, i);
    }
}

#[inline(always)]
fn planet_target_at(w: &mut World, i: usize) {
    let c = &w.entities[i].c;
    if c.ship.is_none() || w.group::<TravelState>(c).is_some_and(|t| t.planet_target.is_some()) {
        return;
    }
    w.group_or_insert::<TravelState>(i).planet_target = Some(PlanetTarget);
}

/// PlanetTargetProvider, PlanetAnimationProvider and PlanetDataProvider,
/// adjacent in the order, fused (each touches only the visited entity: see
/// providers::head_providers for why that is exact): the first acts on
/// ships, the others on planets.
pub fn planet_providers(w: &mut World) {
    for k in 0..w.kinds.ships.len() {
        planet_target_at(w, w.kinds.ships[k] as usize);
    }
    for k in 0..w.kinds.rest.len() {
        let i = w.kinds.rest[k] as usize;
        planet_animation_at(w, i);
        planet_data_check(w, &w.entities[i].c);
    }
}

/// TS `PlanetAnimationProvider`: a planet's AnimationComponent from its
/// PlanetData (`update: [PlanetData]`: PlanetData never changes in the
/// slice).
pub fn planet_animation_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        planet_animation_at(w, i);
    }
}

#[inline(always)]
fn planet_animation_at(w: &mut World, i: usize) {
    let c = &w.entities[i].c;
    if c.kind != Kind::World {
        return;
    }
    let Some(g) = w.group::<WorldEntityState>(c) else { return };
    if let (Some(pd), None) = (g.planet_data, g.planet_animation) {
        w.group_mut::<WorldEntityState>(i).unwrap().planet_animation = Some(pd);
    }
}

/// TS `PlanetDataProvider` (ProvideFromCache): PlanetData for a Planet
/// lacking it. Every planet has it from its insertion on.
pub fn planet_data_provider(w: &mut World) {
    for e in &w.entities {
        planet_data_check(w, &e.c);
    }
}

#[inline(always)]
fn planet_data_check(w: &World, c: &Components) {
    if let Some(g) = w.group::<WorldEntityState>(c) {
        if g.planet.is_some() && g.planet_data.is_none() {
            panic!("unsupported in the travel stage: a Planet without PlanetData");
        }
    }
}

// ------------------------------------------------------------ physics

pub(crate) const OVERSPEED_DECAY_FACTOR: f64 = 0.8;
/// jump_plugin.ts JUMP_BASE_SPEED.
pub const JUMP_BASE_SPEED: f64 = 1500.0;
/// arrival_brake.ts HYPERSPACE_ARRIVAL_BRAKE_MS.
pub const HYPERSPACE_ARRIVAL_BRAKE_MS: f64 = 800.0;

pub use crate::systems::npc::uncharged_turn_rate;

/// afterburner_plugin.ts `decayedSpeedCap`.
pub(crate) fn decayed_speed_cap(ceiling: f64, speed: f64, decay: f64, delta_s: f64) -> f64 {
    let overspeed = speed - ceiling;
    if overspeed <= 0.0 {
        return ceiling;
    }
    ceiling + m::js_max(0.0, overspeed - decay * delta_s)
}

/// arrival_brake.ts `arrivalBrakeCap`.
fn arrival_brake_cap(b: &ArrivalBrake, cruise: f64) -> f64 {
    let t = m::js_min(1.0, m::js_max(0.0, b.remaining_ms / HYPERSPACE_ARRIVAL_BRAKE_MS));
    m::js_max(cruise, cruise + (b.from_speed - cruise) * t)
}

/// jump_plugin.ts `jumpRate`.
fn jump_rate(p: &ShipPhys) -> f64 {
    match p.jump_speed_mult {
        Some(r) if r > 0.0 => r,
        _ => 1.0,
    }
}

/// jump_plugin.ts `npcDepartureTimings`: (spinupMs, departMs).
fn npc_departure_timings(rate: f64) -> (f64, f64) {
    let r = if rate > 0.0 { rate } else { 1.0 };
    let spinup = m::round(1000.0 / (r * r));
    (spinup, m::round((1000.0 + 2000.0) / r) - spinup)
}

/// jump_plugin.ts `jumpTimings`, of a player's (or its follower's) jump.
struct JumpTimings {
    clock: f64,
    depart: f64,
    spinup: f64,
    min_burn: f64,
    warp_up: f64,
}

const WARP_UP_MS: f64 = 4667.0;
const JUMP_CLOCK_MS: f64 = 4800.0;
const JUMP_SPINUP_DELAY_MS: f64 = 400.0;
const JUMP_DEPART_DELAY_MS: f64 = 3400.0;
const JUMP_MIN_BURN_MS: f64 = 500.0;
const JUMP_CLOCK_X2_SCALE: f64 = 2.0 * 4.209 / 6.078;
const JUMP_BURN_ANGLE: f64 = std::f64::consts::PI / 4.0;
const PLAYER_JUMP_ARRIVAL_MARGIN_S: f64 = 1.0;

fn jump_timings(r: f64, double_speed: bool) -> JumpTimings {
    let s = if double_speed { JUMP_CLOCK_X2_SCALE } else { 1.0 };
    let clock = m::round(JUMP_CLOCK_MS * s / r);
    JumpTimings {
        clock,
        depart: clock - m::round((JUMP_CLOCK_MS - JUMP_DEPART_DELAY_MS) * s / (r * r)),
        spinup: m::round(JUMP_SPINUP_DELAY_MS * s / r),
        min_burn: m::round(JUMP_MIN_BURN_MS * s / r),
        warp_up: m::round(WARP_UP_MS * s / r),
    }
}

/// jump_plugin.ts `jumpBurnMs`.
fn jump_burn_ms(j: &Jump, rate: f64) -> f64 {
    if j.to.is_some() {
        return match (j.depart_at, j.stage_start) {
            (Some(d), Some(s)) => m::js_max(1.0, d - s),
            _ => jump_timings(rate, j.double_speed).depart,
        };
    }
    let (_, depart) = npc_departure_timings(rate);
    let departs = if j.stage == JumpStage::Accelerating { j.stage_start.map(|s| s + depart) } else { None };
    match (departs, j.stage_start) {
        (Some(d), Some(s)) => m::js_max(1.0, d - s),
        _ => depart,
    }
}

/// TS `EffectiveMovementPhysicsSystem` (afterburner_plugin.ts, name
/// 'EffectiveMovementPhysics'), args ShipPhysics, MovementPhysics,
/// MovementState. The player's afterburner and StrictPlay:
/// `player::control::burn`; no ionization
/// charge in the travel stage (refused at load), the combat2 stage's
/// ionSlowdown from `ionization::ion_factors`.
pub fn effective_movement_physics(w: &mut World, _data: &Data) {
    let time = w.time;
    for i in 0..w.entities.len() {
        effective_movement_physics_at(w, time, i);
    }
}

/// `effective_movement_physics` on entity `i`.
#[inline(always)]
fn effective_movement_physics_at(w: &mut World, time: crate::world::Time, i: usize) {
    {
        let c = &w.entities[i].c;
        let (Some(_), Some(_), Some(_)) = (c.ship.as_ref(), c.physics.as_ref(), c.movement.as_ref()) else { return };
        let Some(sp) = ship_phys(w, c) else {
            panic!("travel: ship without ShipPhysics");
        };
        let tg = w.group::<TravelState>(c);
        let jump = tg.and_then(|t| t.jump);
        let base_turn = uncharged_turn_rate(sp.turn_rate);
        let mut brake = tg.and_then(|t| t.arrival_brake);
        let (strict, boost, thrust) = crate::systems::player::control::burn(w, i, sp.afterburner, time.delta_s); // player-track hook
        let ceiling = sp.speed * strict * 1.0 * boost;
        if let Some(b) = brake.as_mut() {
            b.remaining_ms -= time.delta_ms;
            let g = w.group_mut::<TravelState>(i).unwrap();
            g.arrival_brake = if b.remaining_ms <= 0.0 { None } else { Some(*b) };
        }
        let (ion_acc, ion_turn) = crate::systems::ionization::ion_factors(w, i, sp.turn_rate); // combat-track hook
        let e = &mut w.entities[i];
        let ms = e.c.movement.as_mut().unwrap();
        let mp = e.c.physics.as_mut().unwrap();
        if let Some(b) = brake {
            let cap = arrival_brake_cap(&b, ceiling);
            mp.max_velocity = cap;
            if ms.velocity.length() > cap {
                ms.velocity = ms.velocity.shorten_to_length(cap);
            }
            if let Some(ts) = ms.target_speed() {
                if ts > cap {
                    ms.set_target_speed(Some(cap));
                }
            }
        } else {
            mp.max_velocity = decayed_speed_cap(ceiling, ms.velocity.length(),
                sp.acceleration * OVERSPEED_DECAY_FACTOR, time.delta_s);
        }
        mp.acceleration = ion_acc * sp.acceleration * thrust;
        mp.turn_rate = base_turn * ion_turn;
        mp.movement_type = if sp.inertialess { MovementType::Inertialess } else { MovementType::Inertial };
        if let Some(j) = jump {
            if j.stage == JumpStage::Accelerating {
                mp.max_velocity = JUMP_BASE_SPEED;
                mp.acceleration = JUMP_BASE_SPEED / (jump_burn_ms(&j, jump_rate(&sp)) / 1000.0);
            }
        }
    }
}

// ------------------------------------------------------------ jumps

const JUMP_STOPPED_SPEED: f64 = 60.0;
const JUMP_BRAKE_TIME_S: f64 = 3.2;
const JUMP_BRAKE_MIN_DECEL: f64 = 30.0;
const ALIGNED_TOLERANCE: f64 = 1e-9;
/// jump_plugin.ts JUMP_DISTANCE (the no-jump radius).
pub const JUMP_DISTANCE: f64 = 1000.0;

/// jump_plugin.ts `beginDepartureJump` (an NPC's vanishing departure).
pub fn begin_departure_jump(w: &mut World, _data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let ms = c.movement.as_ref().unwrap();
    let sp = ship_phys(w, c).expect("a ship's ShipPhysics");
    let outward = Vec2::new(ms.position.x(), ms.position.y());
    let direction = if outward.length_squared() > 1e-12 { outward.angle() } else { Angle::new(ms.rotation.angle) };
    w.group_or_insert::<TravelState>(i).jump = Some(Jump {
        stage: if sp.can_jump_without_slowing { JumpStage::Aligning } else { JumpStage::Stopping },
        direction: direction.angle,
        stage_start: None,
        brake: None,
        to: None,
        follows: None,
        depart_at: None,
        double_speed: false,
    });
}

/// NpcDecisionSystem's early bails the travel stage adds: mode 'depart'
/// and a JumpComponent (npc_decision.ts, above every draw).
#[inline]
pub fn decision_bails(w: &World, c: &Components, npc: &crate::components::Npc) -> bool {
    npc.mode == Some(crate::components::NpcMode::Depart) || jumping(w, c)
}

/// npc_departure.ts NPC_DEPART_RADIUS.
pub(crate) const NPC_DEPART_RADIUS: f64 = JUMP_DISTANCE + 500.0 * 3.0;

/// NpcSteeringSystem's 'depart' arm (npc_steering.ts): past the no-jump
/// radius, jump out (departByJump: not disabled, not held in the system); otherwise fly outward (steerOutward), along the gate's
/// emergence heading for a ship that came out of a hypergate.
pub fn steer_depart(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let ms = c.movement.unwrap();
    let r = Vec2::new(ms.position.x(), ms.position.y()).length();
    if r > JUMP_DISTANCE && c.disabled.is_none() && !crate::systems::encounters::held(w, c) {
        begin_departure_jump(w, data, i);
        return;
    }
    // steerOutward
    if r > NPC_DEPART_RADIUS {
        return;
    }
    let npc_heading = w.parts(&w.entities[i].c).and_then(|p| p.npc).and_then(|n| n.depart_heading);
    let ms = w.entities[i].c.movement.as_mut().unwrap();
    let away = match npc_heading {
        Some(h) => Angle::new(h).unit_vector(),
        None => Vec2::new(ms.position.x(), ms.position.y()),
    };
    let heading = if away.length_squared() > 1e-12 { away.angle() } else { Angle::new(0.0) };
    ms.set_turn_to(Some(heading));
    ms.turn_back = false;
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < 0.8 { 1.0 } else { 0.0 };
}

/// Whether the entity has a JumpComponent.
#[inline]
pub fn jumping(w: &World, c: &Components) -> bool {
    w.group::<TravelState>(c).is_some_and(|t| t.jump.is_some())
}

/// TS `JumpDisableCancelSystem` (disabled_plugin.ts): a disabled ship's
/// jump ends and it stops dead. A player's route gets the destination back.
/// (The warp-up stop sound is display-only.)
pub fn jump_disable_cancel_system(w: &mut World) {
    // Only a jumping ship (TravelState::jump; free slots are EMPTY) can be
    // cancelled: without one, skip the scan.
    if !w.travel.slots().iter().any(|t| t.jump.is_some()) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if c.disabled.is_none() || c.movement.is_none() || !jumping(w, c) {
            continue;
        }
        let j = w.group_mut::<TravelState>(i).unwrap().jump.take().unwrap();
        if let (Some(to), None, true) = (j.to, j.follows, j.stage != JumpStage::Arriving) { // player-track hook
            crate::systems::player::nav::return_to_route(w, i, to);
        }
        // (An arriving one's hops go with the jump.)
        if let Some((p, s)) = w.group_split::<crate::groups::PlayerState>(i) {
            p.jump_via.take().iter_mut().for_each(|v| v.release(&mut s.ids));
        }
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        ms.velocity = Vec2::new(0.0, 0.0);
        ms.set_target_speed(Some(0.0));
        ms.accelerating = 0.0;
        ms.turning = 0.0;
        ms.set_turn_to(None);
        ms.turn_back = false;
        if j.stage != JumpStage::Arriving {
            // Clips the warp-up.
            let uuid = w.entities[i].uuid;
            crate::outbox::tell(w, "PlayerSoundEvent", Some(&[uuid]), |r, _| {
                r.text("id", WARP_UP_SOUND);
                r.flag("stop", true);
            });
        }
    }
}

const WARP_UP_SOUND: &str = "nova:128";
const WARP_UP_X2_SOUND: &str = "nova:129";

/// TS `JumpSequenceSystem` (jump_plugin.ts).
pub fn jump_sequence_system(w: &mut World, data: &Data) {
    let time = w.time;
    for i in 0..w.entities.len() {
        jump_sequence_at(w, data, time, i);
    }
}

/// What the ship at `i` does in a step in which it begins to jump away: its jump, and how fast it flies then. The world is as it
/// was after it. For `derive_check`.
pub(crate) fn first_step_of_a_departure(w: &mut World, data: &Data, i: usize) -> (Jump, f64) {
    let before = w.entities[i].c.movement;
    begin_departure_jump(w, data, i);
    let step = crate::world::Time { delta_s: 1.0 / 60.0, delta_ms: 1000.0 / 60.0, ..w.time };
    jump_sequence_at(w, data, step, i);
    let jump = w.group_mut::<TravelState>(i).and_then(|t| t.jump.take()).expect("it has only begun");
    let speed = w.entities[i].c.movement.expect("a ship").velocity.length();
    w.entities[i].c.movement = before;
    (jump, speed)
}

/// The ship at `i` goes on in a step with the jump that it came with: that jump then (none: it is over). What it flies by is made anew, and the end of a jump takes its fuel.
/// One whose armor is too low is disabled first, as in every step, and its jump ends with that. For `derive_check`.
pub(crate) fn first_step_of_a_jump(w: &mut World, data: &Data, i: usize) -> Option<Jump> {
    let time = w.time;
    combat::ship_disable_at(w, data, i);
    jump_disable_cancel_system(w);
    jump_sequence_at(w, data, time, i);
    effective_movement_physics_at(w, time, i);
    w.group::<TravelState>(&w.entities[i].c).and_then(|t| t.jump)
}

/// `jump_sequence_system` on entity `i`.
#[inline(always)]
fn jump_sequence_at(w: &mut World, data: &Data, time: crate::world::Time, i: usize) {
    {
        let c = &w.entities[i].c;
        if c.movement.is_none() {
            return;
        }
        let Some(mut j) = w.group::<TravelState>(c).and_then(|t| t.jump) else { return };
        // A follower's jump is over with its leader's.
        if j.follows.is_some_and(|f| w.get(f).is_none_or(|e| !jumping(w, &e.c))) {
            w.group_mut::<TravelState>(i).unwrap().jump = None;
            return;
        }
        let sp = ship_phys(w, c).expect("a jumping ship's ShipPhysics");
        if j.to.is_some() {
            return clocked_jump_at(w, data, time, i, j, &sp);
        }
        let mut delete = false;
        {
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            // overrideControls
            ms.accelerating = 0.0;
            ms.turning = 0.0;
            ms.set_turn_to(None);
            ms.turn_back = false;
            let target = Angle::new(j.direction);
            let rate = jump_rate(&sp);
            if j.stage == JumpStage::Stopping && j.brake.is_none() && !sp.inertialess {
                j.brake = Some(m::js_max(ms.velocity.length() / JUMP_BRAKE_TIME_S, JUMP_BRAKE_MIN_DECEL));
            }
            if let Some(brake) = j.brake {
                if matches!(j.stage, JumpStage::Stopping | JumpStage::Aligning | JumpStage::Spinup) {
                    let speed = ms.velocity.length();
                    let shed = brake * time.delta_s;
                    ms.velocity = if speed > shed { ms.velocity.scale((speed - shed) / speed) } else { Vec2::new(0.0, 0.0) };
                }
            }
            match j.stage {
                JumpStage::Stopping => {
                    let speed = ms.velocity.length();
                    if sp.inertialess {
                        let shed = sp.acceleration * time.delta_s;
                        let slower = m::js_max(JUMP_STOPPED_SPEED, speed - shed);
                        if speed > slower {
                            ms.velocity = ms.velocity.scale(slower / speed);
                        }
                        ms.set_target_speed(Some(m::js_min(slower, speed)));
                    } else {
                        ms.turn_back = true;
                    }
                    if ms.velocity.length() <= JUMP_STOPPED_SPEED {
                        j.stage = JumpStage::Aligning;
                    }
                }
                JumpStage::Aligning => {
                    ms.set_turn_to(Some(target));
                    let misalignment = ms.rotation.distance_to(target).angle;
                    if m::abs(misalignment) < ALIGNED_TOLERANCE {
                        ms.set_turn_to(None);
                        ms.rotation = target;
                        j.stage = JumpStage::Spinup;
                        j.stage_start = Some(time.time);
                    }
                }
                JumpStage::Spinup => {
                    ms.set_turn_to(Some(target));
                    let held = time.time - j.stage_start.unwrap_or(time.time);
                    if held >= npc_departure_timings(rate).0 {
                        j.stage = JumpStage::Accelerating;
                        j.stage_start = Some(time.time);
                    }
                }
                JumpStage::Accelerating => {
                    ms.set_turn_to(Some(target));
                    ms.accelerating = 1.0;
                    let (_, depart) = npc_departure_timings(rate);
                    let departs_at = j.stage_start.unwrap_or(time.time) + depart;
                    if time.time >= departs_at {
                        delete = true;
                    }
                }
                JumpStage::Arriving => crate::fault::note(|| "unsupported in the travel stage: a jump arriving".into()),
            }
        }
        if delete {
            // entities.delete(uuid): queues the DeleteEvent
            // (TargetRemovedSystem clears targets naming it).
            let uuid = w.entities[i].uuid;
            crate::systems::combat::delete_entity(w, data, uuid);
        } else {
            w.group_mut::<TravelState>(i).unwrap().jump = Some(j);
        }
    }
}

/// `jump_sequence_at` for a jump that leads somewhere (`clocked`: a player's,
/// or a follower's): it departs when the fixed clock says so.
#[inline(never)]
fn clocked_jump_at(w: &mut World, data: &Data, time: crate::world::Time, i: usize, mut j: Jump, sp: &ShipPhys) {
    let double_speed = crate::systems::player::nav::double_speed(w, data);
    let rate = jump_rate(sp);
    let mut timings = jump_timings(rate, j.double_speed);
    let start_clock = |j: &mut Jump, timings: &mut JumpTimings| {
        j.double_speed = double_speed;
        *timings = jump_timings(rate, double_speed);
        j.depart_at = Some(time.time + timings.clock);
    };
    let ms = w.entities[i].c.movement.as_mut().unwrap();
    // overrideControls
    ms.accelerating = 0.0;
    ms.turning = 0.0;
    ms.set_turn_to(None);
    ms.turn_back = false;
    let target = Angle::new(j.direction);
    if j.stage == JumpStage::Stopping && j.brake.is_none() && !sp.inertialess {
        j.brake = Some(m::js_max(ms.velocity.length() / JUMP_BRAKE_TIME_S, JUMP_BRAKE_MIN_DECEL));
    }
    if let (Some(brake), JumpStage::Stopping | JumpStage::Aligning | JumpStage::Spinup) = (j.brake, j.stage) {
        let speed = ms.velocity.length();
        let shed = brake * time.delta_s;
        ms.velocity = if speed > shed { ms.velocity.scale((speed - shed) / speed) } else { Vec2::new(0.0, 0.0) };
    }
    match j.stage {
        JumpStage::Stopping => {
            let speed = ms.velocity.length();
            if sp.inertialess {
                let shed = sp.acceleration * time.delta_s;
                let slower = m::js_max(JUMP_STOPPED_SPEED, speed - shed);
                if speed > slower {
                    ms.velocity = ms.velocity.scale(slower / speed);
                }
                ms.set_target_speed(Some(m::js_min(slower, speed)));
            } else {
                ms.turn_back = true;
            }
            if ms.velocity.length() <= JUMP_STOPPED_SPEED {
                j.stage = JumpStage::Aligning;
                start_clock(&mut j, &mut timings);
            }
        }
        JumpStage::Aligning => {
            ms.set_turn_to(Some(target));
            if j.depart_at.is_none() {
                start_clock(&mut j, &mut timings);
            }
            let depart_at = j.depart_at.unwrap();
            let misalignment = m::abs(ms.rotation.distance_to(target).angle);
            let aligned = misalignment < ALIGNED_TOLERANCE;
            let burn_due = time.time >= depart_at - timings.min_burn
                || (!aligned && misalignment <= JUMP_BURN_ANGLE && time.time >= depart_at - timings.depart);
            if aligned || burn_due {
                if aligned {
                    ms.set_turn_to(None);
                    ms.rotation = target;
                }
                j.stage = if burn_due { JumpStage::Accelerating } else { JumpStage::Spinup };
                j.stage_start = Some(time.time);
            }
        }
        JumpStage::Spinup => {
            ms.set_turn_to(Some(target));
            let held = time.time - j.stage_start.unwrap_or(time.time);
            let burn_now = match j.depart_at {
                None => held >= timings.spinup,
                Some(d) => time.time >= d - timings.min_burn
                    || (held >= timings.spinup && time.time >= d - timings.depart),
            };
            if burn_now {
                j.stage = JumpStage::Accelerating;
                j.stage_start = Some(time.time);
            }
        }
        JumpStage::Accelerating => {
            ms.set_turn_to(Some(target));
            ms.accelerating = 1.0;
            let departs_at = j.depart_at.unwrap_or_else(|| j.stage_start.unwrap_or(time.time) + timings.depart);
            if time.time >= departs_at {
                j.stage = JumpStage::Arriving;
                j.stage_start = None;
                j.depart_at = None;
                if j.follows.is_none() {
                    let arrival_distance = JUMP_DISTANCE + sp.speed * PLAYER_JUMP_ARRIVAL_MARGIN_S;
                    let unit = target.unit_vector();
                    crate::systems::player::nav::teleport(ms,
                        crate::math::Position::new(-unit.x * arrival_distance, -unit.y * arrival_distance),
                        unit.scale(sp.speed));
                    ms.rotation = target;
                    ms.set_turn_to(Some(target));
                    ms.set_target_speed(Some(sp.speed));
                    let fuel = w.entities[i].c.parts.and_then(|h| w.ship_parts.get_mut(h).fuel.as_mut());
                    if let Some(f) = fuel {
                        f.current = m::js_max(f.min, f.current - crate::systems::player::nav::FUEL_PER_JUMP);
                    }
                }
                w.events.push(crate::events::Event::InitiateJump { target: w.entities[i].uuid });
            }
        }
        // Back in a world (this one's, or the next one's): it is there.
        JumpStage::Arriving => {
            let far = Vec2::new(ms.position.x(), ms.position.y()).length();
            let radius = w.parts(&w.entities[i].c).and_then(|p| p.ship_physics.as_ref())
                .map(|p| crate::systems::player::nav::jump_radius(p.num[crate::components::phys::JUMP_DISTANCE_MOD]));
            let t = w.group_mut::<TravelState>(i).unwrap();
            t.jump = None;
            if far >= radius.unwrap() {
                t.hyperspace_arrival = Some(time.time);
            }
            if let Some((p, s)) = w.group_split::<crate::groups::PlayerState>(i) {
                p.jump_via.take().iter_mut().for_each(|v| v.release(&mut s.ids));
            }
            return;
        }
    }
    w.group_mut::<TravelState>(i).unwrap().jump = Some(j);
    // warpUpStartsNow
    if let Some(at) = j.depart_at.filter(|_| j.stage != JumpStage::Arriving) {
        let start = m::js_max(at - timings.clock, at - timings.warp_up);
        if time.time >= start && time.time - time.delta_ms < start {
            let uuid = w.entities[i].uuid;
            crate::outbox::tell(w, "PlayerSoundEvent", Some(&[uuid]), |r, _| {
                r.text("id", if j.double_speed { WARP_UP_X2_SOUND } else { WARP_UP_SOUND });
                r.number("fitMs", at - time.time);
            });
        }
    }
}

/// ShipCargoProvider (ship stage only: `cargo`), JumpSequenceSystem,
/// EffectiveMovementPhysics, GravitySystem and DisabledMovementSystem, adjacent in every travel
/// stage's order, in ONE pass over the entities. Exact for the reason
/// providers::head_providers gives: each system visits the entities in
/// insertion order and reads or writes only the visited ship's own
/// components and groups (gravity also reads the planets' positions, which
/// none of them moves: `gravity_wells` is taken once, before the pass); a
/// departing ship is removed as a tombstone, which the later systems skip
/// as before, and its DeleteEvent is the only event queued, in the same
/// order; no RNG draws.
pub fn travel_block(w: &mut World, data: &Data, cargo: bool) {
    let time = w.time;
    with_gravity_wells(w, data, |w, wells| {
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            if cargo {
                crate::systems::ship::ship_cargo_at(w, i);
            }
            jump_sequence_at(w, data, time, i);
            effective_movement_physics_at(w, time, i);
            if w.flags.has(Flags::BURNERS) {
                crate::systems::ai2::steer::npc_afterburner_at(w, data, i);
            }
            if !wells.is_empty() {
                gravity_at(w, wells, time.delta_s, i);
            }
            combat::disabled_movement_at(&mut w.entities[i].c, time.delta_s);
        }
    });
}

/// `travel_block` (with ShipCargoProvider), cut after GravitySystem for the
/// escorts stage: `between` holds the systems the order puts there, which
/// read other ships' velocities.
pub fn travel_block_split(w: &mut World, data: &Data, between: impl FnOnce(&mut World)) {
    let time = w.time;
    with_gravity_wells(w, data, |w, wells| {
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            crate::systems::ship::ship_cargo_at(w, i);
            jump_sequence_at(w, data, time, i);
            effective_movement_physics_at(w, time, i);
            if w.flags.has(Flags::BURNERS) {
                crate::systems::ai2::steer::npc_afterburner_at(w, data, i);
            }
            if !wells.is_empty() {
                gravity_at(w, wells, time.delta_s, i);
            }
        }
    });
    between(w);
    combat::disabled_movement_system(w);
}

// ------------------------------------------------------------ gravity

const GRAVITY_NEAR_PER_UNIT: f64 = 30.0;
const GRAVITY_FAR_PER_UNIT: f64 = 8.6e6;
const GRAVITY_REFERENCE_DISTANCE_SQUARED: f64 = GRAVITY_FAR_PER_UNIT / GRAVITY_NEAR_PER_UNIT;

fn gravity_falloff(distance: f64) -> f64 {
    let squared = distance * distance;
    if !(squared > GRAVITY_REFERENCE_DISTANCE_SQUARED) {
        return 1.0;
    }
    GRAVITY_REFERENCE_DISTANCE_SQUARED / squared
}

/// TS `GravitySystem` (gravity_plugin.ts): every planet with a non-zero
/// PlanetData.gravity pulls inertial, non-jumping ships.
pub fn gravity_system(w: &mut World, data: &Data) {
    let delta_s = w.time.delta_s;
    with_gravity_wells(w, data, |w, wells| {
        if wells.is_empty() {
            return;
        }
        for i in 0..w.entities.len() {
            gravity_at(w, wells, delta_s, i);
        }
    });
}

/// GravitySystem's GravityWellQuery: PlanetData + MovementState, in
/// insertion order: (x, y, gravity) of every well with non-zero gravity.
/// Reuses a per-thread scratch buffer so `travel_block` allocates nothing.
fn with_gravity_wells(w: &mut World, data: &Data, f: impl FnOnce(&mut World, &[(f64, f64, f64)])) {
    if !data.travel.planets.iter().any(|p| p.gravity != 0.0) {
        f(w, &[]);
        return;
    }
    thread_local! {
        static WELLS: std::cell::RefCell<Vec<(f64, f64, f64)>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    WELLS.with(|buf| {
        let mut wells = buf.borrow_mut();
        wells.clear();
        for &i in &w.kinds.rest {
            let e = &w.entities[i as usize];
            let Some(g) = w.group::<WorldEntityState>(&e.c) else { continue };
            let (Some(pd), Some(ms)) = (g.planet_data, e.c.movement.as_ref()) else { continue };
            let gravity = data.travel.planets[pd as usize].gravity;
            if gravity != 0.0 {
                wells.push((ms.position.x(), ms.position.y(), gravity));
            }
        }
        f(w, &wells);
    });
}

/// GravitySystem's pull on entity `i`.
#[inline(always)]
fn gravity_at(w: &mut World, wells: &[(f64, f64, f64)], delta_s: f64, i: usize) {
    {
        let c = &w.entities[i].c;
        let (Some(_), Some(mp), Some(_)) = (c.ship.as_ref(), c.physics.as_ref(), c.movement.as_ref()) else { return };
        let sp = ship_phys(w, c).expect("a ship's ShipPhysics");
        if jumping(w, c) || sp.ignores_gravity || mp.movement_type != MovementType::Inertial {
            return;
        }
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        let (mut x, mut y) = (0.0, 0.0);
        for &(px, py, gravity) in wells {
            let dx = wrap_nearest_delta(px - ms.position.x());
            let dy = wrap_nearest_delta(py - ms.position.y());
            let distance = m::sqrt(dx * dx + dy * dy);
            if !(distance > 0.0) {
                continue;
            }
            let dv = GRAVITY_NEAR_PER_UNIT * gravity * gravity_falloff(distance) * delta_s / distance;
            x += dx * dv;
            y += dy * dv;
        }
        ms.velocity = ms.velocity.add(Vec2::new(x, y));
    }
}
