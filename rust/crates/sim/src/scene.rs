//! Loads a scene bundle written by rust/ts_harness/run_scene.mjs: the genesis
//! world state (after every ship was staged and inserted, before tick 1), the
//! TS system order of the reduced world, and the game data the slice reads.

use crate::collision::{AnimFrames, Hull, TypeSet};
use crate::components::*;
use crate::data::*;
use crate::math::{Angle, Position, Vec2};
use crate::tables::GameTables;
use crate::world::{Time, Uuid, World};
use detmath::Random;
use serde_json::Value;
use std::sync::Arc;

pub struct Scene {
    pub world: World,
    pub data: Data,
    /// The TS reduced world's `systemNames` (checked against `crate::SYSTEM_ORDER`).
    pub system_order: Vec<String>,
}

/// A Stat (core/stat.ts).
pub(crate) fn parse_stat(v: &Value) -> Result<Stat, String> {
    Ok(Stat {
        current: num(&v["current"], "Stat.current")?,
        recharge: num(&v["recharge"], "Stat.recharge")?,
        max: num(&v["max"], "Stat.max")?,
        min: num(&v["min"], "Stat.min")?,
    })
}

pub(crate) fn num(v: &Value, what: &str) -> Result<f64, String> {
    v.as_f64().ok_or_else(|| format!("expected number for {}", what))
}

fn vec2(v: &Value, what: &str) -> Result<Vec2, String> {
    Ok(Vec2::new(num(&v["x"], what)?, num(&v["y"], what)?))
}

pub fn parse_movement_state(v: &Value) -> Result<MovementState, String> {
    // The bundle drops undefined-valued keys (JSON), so an absent key is
    // TS undefined and an explicit null is TS null. A target uuid is
    // resolved by the ai stage's npc::parse_genesis (load_bundle refuses it
    // in every other stage); Absent until then.
    let turn_to = match v.get("turnTo") {
        None => TurnTo::Absent,
        Some(Value::Null) => TurnTo::Null,
        Some(o @ Value::Object(_)) => TurnTo::Angle(Angle::new(num(&o["angle"], "turnTo")?)),
        Some(Value::String(_)) => TurnTo::Absent,
        Some(other) => return Err(format!("unsupported turnTo {}", other)),
    };
    Ok(MovementState::new(
        // Decoding a TS Position runs its constructor (wrap) too.
        { let p = vec2(&v["position"], "position")?; Position::new(p.x, p.y) },
        vec2(&v["velocity"], "velocity")?,
        Angle::new(num(&v["rotation"]["angle"], "rotation")?),
        num(&v["turning"], "turning")?,
        v["turnBack"].as_bool().unwrap_or(false),
        num(&v["accelerating"], "accelerating")?,
        turn_to,
        v["targetSpeed"].as_f64(),
        v["teleportCount"].as_f64(),
    ))
}

pub fn parse_movement_physics(v: &Value) -> Result<MovementPhysics, String> {
    let mt = match num(&v["movementType"], "movementType")? {
        0.0 => MovementType::Inertial,
        1.0 => MovementType::Inertialess,
        2.0 => MovementType::Stationary,
        x => return Err(format!("bad movementType {}", x)),
    };
    Ok(MovementPhysics {
        // JSON has no Infinity: the TS bundle writer encodes non-finite
        // numbers as the strings "Infinity" / "-Infinity" / "NaN".
        max_velocity: special_num(&v["maxVelocity"])?,
        turn_rate: num(&v["turnRate"], "turnRate")?,
        acceleration: num(&v["acceleration"], "acceleration")?,
        movement_type: mt,
    })
}

/// A number that may be encoded as "Infinity"/"-Infinity"/"NaN".
pub fn special_num(v: &Value) -> Result<f64, String> {
    match v {
        Value::Number(n) => n.as_f64().ok_or_else(|| format!("expected number, got {}", n)),
        Value::String(s) if s == "Infinity" => Ok(f64::INFINITY),
        Value::String(s) if s == "-Infinity" => Ok(f64::NEG_INFINITY),
        Value::String(s) if s == "NaN" => Ok(f64::NAN),
        other => Err(format!("expected number, got {}", other)),
    }
}

/// The longest tick there can be.
const MAX_DELTA_MS: f64 = 1000.0;

pub fn load_bundle(text: &str) -> Result<Scene, String> {
    load_bundle_with(text, None)
}

/// `load_bundle`, with the hull templates given (`hulls`: derived from
/// the game data files by `scene_hulls`) instead of read from the
/// bundle's `hulls.spriteSheets`. Exactly one of the two must be there:
/// a bundle without hulls and none given is refused (it would silently
/// collide nothing), and so is one that has both.
///
/// The ships that only an input brings are read from its record (`systems::player::arrival`), and those that come of themselves
/// are made of the data (`systems::spawn::template`).
pub fn load_bundle_with(text: &str, hulls: Option<crate::collision::HullData>) -> Result<Scene, String> {
    load_text(text, hulls, false)
}

/// `load_bundle` of a dump of a room in mid-play, to compare another with. In it, as in a baseline, who came in the last tick
/// lacks what the next one gives them; what the others lack is not made up for, as it is in a baseline.
pub fn load_dump(text: &str) -> Result<Scene, String> {
    load_text(text, None, true)
}

/// The hurt hull of a fighter flying home, which TS's joiner has made from what `bays.rs` makes it from here, `CollisionHitter` and `CollectableEscort`: taken out,
/// for a genesis has none. Who has one and not the other is an error, since the two rooms would not be the same.
fn take_hurt_hulls(b: &mut Value) -> Result<(), String> {
    for e in b.pointer_mut("/genesis/entities").and_then(Value::as_array_mut).into_iter().flatten() {
        let uuid = e["uuid"].clone();
        if e["components"].get("Ship").is_some() {
            take_hurt_hull(&mut e["components"], &uuid)?;
        }
    }
    Ok(())
}

/// The same of one ship's components `c`.
pub(crate) fn take_hurt_hull(c: &mut Value, uuid: &Value) -> Result<(), String> {
    let Some(c) = c.as_object_mut() else { return Ok(()) };
    let ours = c.contains_key("CollisionHitter") && c.contains_key("CollectableEscort");
    if c.remove("HurtboxHullComponent").is_some() != ours {
        return Err(format!("{}: {} a HurtboxHullComponent", uuid, if ours { "flies home without" } else { "does not fly home and has" }));
    }
    Ok(())
}

/// The keys of a bundle that the game's tables are read from. All others are the room's.
pub const TABLE_KEYS: [&str; 9] = ["systemOrder", "gameData", "outfitOrder", "weaponOrder", "hulls", "otherIds", "systems", "law", "junk"];

/// Whose data a text is of: what the page reckons, and only compared here. A text without it, or with an empty one, is refused: two that
/// say nothing would else count as of one data.
const DATA_ID: &str = "dataId";

fn data_id(b: &Value, whose: &str) -> Result<String, String> {
    match b.get(DATA_ID) {
        Some(Value::String(id)) if !id.is_empty() => Ok(id.clone()),
        None => Err(format!("{whose} has no {DATA_ID}: whose data it is of is not known")),
        Some(other) => Err(format!("{whose} has the {DATA_ID} {other}, which names no data")),
    }
}

fn parsed(text: &str) -> Result<Value, String> {
    let b: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    if b.is_object() { Ok(b) } else { Err("not an object".into()) }
}

/// The game's tables of `text`, for any number of rooms (`load_room`): the `TABLE_KEYS` of a bundle, and `dataId`.
pub fn load_tables(text: &str) -> Result<Arc<GameTables>, String> {
    load_tables_with(text, |_| Ok(None))
}

/// `load_tables`, with the hull templates that `hulls` makes of its `gameData`, if any (`load_bundle_with`).
pub fn load_tables_with(text: &str, hulls: impl FnOnce(&Value) -> Result<Option<crate::collision::HullData>, String>) -> Result<Arc<GameTables>, String> {
    let mut b = parsed(text)?;
    let id = data_id(&b, "the text of the tables")?;
    if let Some(k) = b.as_object().expect("parsed").keys().find(|k| *k != DATA_ID && !TABLE_KEYS.contains(&k.as_str())) {
        return Err(format!("the text of the tables has {k}, which is none of them"));
    }
    check_numbers(&mut b)?;
    let hulls = hulls(&b["gameData"])?;
    Ok(Arc::new(GameTables { data_id: id, ..read_tables(&mut b, hulls)? }))
}

/// The room of `text` on the tables `game`, which must be of the same data: all of a bundle but its `TABLE_KEYS`, and `dataId`.
pub fn load_room(text: &str, game: &Arc<GameTables>) -> Result<Scene, String> {
    let mut b = parsed(text)?;
    let id = data_id(&b, "the text of the room")?;
    if let Some(k) = TABLE_KEYS.into_iter().find(|k| b.get(*k).is_some()) {
        return Err(format!("the text of the room has {k}, which is of the tables"));
    }
    if id != game.data_id {
        return Err(format!("the room is of the data {:?}, and the tables there are of {:?}", id, game.data_id));
    }
    check_complete(&b).and_then(|()| check_numbers(&mut b)).and_then(|()| read_room(&mut b, game.clone(), false))
        .map_err(|why| of_the_room(&why))
}

/// The room `b`, of the same scene as `data`, on its tables. For `derive_check`.
pub(crate) fn load_beside(b: &Value, data: &Data) -> Result<Scene, String> {
    let mut b = b.clone();
    check_complete(&b).and_then(|()| check_numbers(&mut b)).and_then(|()| read_room(&mut b, data.game.clone(), false))
}

/// A refusal of a whole bundle, whose room it is, as `load_room` says it. The text is named where a line begins; what comes later may be the room's own words.
pub fn of_the_room(why: &str) -> String {
    let named = |l: &str| ["the bundle ", "bundle ", "encounters stage: the bundle "].into_iter().find_map(|b| Some(format!("the room's text {}", l.strip_prefix(b)?)));
    why.split('\n').map(|l| named(l).unwrap_or_else(|| l.to_string())).collect::<Vec<_>>().join("\n")
}

/// A whole bundle: its tables, and then the room on them, by the same two (`read_tables`, `read_room`).
fn load_text(text: &str, hulls: Option<crate::collision::HullData>, dump: bool) -> Result<Scene, String> {
    let mut b: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    check_complete(&b)?;
    check_numbers(&mut b)?;
    if dump {
        take_hurt_hulls(&mut b)?;
        let of = |kind: &Value| matches!(kind.as_str(), Some("projectile" | "beam" | "blast"));
        let Some(Value::Array(all)) = b.pointer_mut("/genesis/entities").map(Value::take) else { return Err("genesis.entities".into()) };
        let (flying, ships): (Vec<Value>, Vec<Value>) = all.into_iter().partition(|e| of(&e["kind"]));
        (b["genesis"]["entities"], b["flying"]) = (ships.into(), flying.into());
    }
    let game = read_tables(&mut take_tables(&mut b), hulls)?;
    read_room(&mut b, Arc::new(game), dump)
}

/// What of a whole bundle is of the game's tables, taken out of it: `b` is the room's then. (Each has no `dataId` yet.)
pub fn take_tables(b: &mut Value) -> Value {
    Value::Object(TABLE_KEYS.into_iter().filter_map(|k| Some((k.to_string(), b.as_object_mut()?.remove(k)?))).collect())
}

/// A load begins: nothing of the room before it is known any more.
fn begin() {
    crate::fault::begin();
    crate::systems::npc::forget_hit_facts();
}

/// The tables of `b`, with `hulls` or else its own.
fn read_tables(b: &mut Value, hulls: Option<crate::collision::HullData>) -> Result<GameTables, String> {
    let sheets = &b["hulls"]["spriteSheets"];
    let hulls = match (hulls, sheets.is_null()) {
        (Some(h), true) => h,
        (None, false) => crate::collision::HullData::from_json(sheets)?,
        (Some(_), false) => return Err("bundle has hulls.spriteSheets and derived hulls were given too".into()),
        (None, true) => return Err("bundle has no hulls.spriteSheets: derive them from the game data (scene_hulls)".into()),
    };
    begin();
    let game = crate::tables::read(b, hulls);
    // (Refused or not, nothing is left noted.)
    let noted = crate::fault::take();
    game.and_then(|game| noted.map_or(Ok(game), Err))
}

/// The room of `b` (`dump`: as `load_dump` has it) on the tables `game`.
fn read_room(b: &mut Value, game: Arc<GameTables>, dump: bool) -> Result<Scene, String> {
    begin();
    let system_order = game.system_order.clone();
    let (mut data, mut wrong) = (Data::of(game), Vec::new());
    data.loading = true;
    let world = load_checked(b, &mut data, &mut wrong, dump).map_err(|last| {
        wrong.push(last);
        crate::baseline::all(wrong)
    });
    crate::fault::take();
    Ok(Scene { world: world?, data, system_order })
}

/// What every bundle has. Without it something would be missing in this peer's room alone.
fn check_complete(b: &Value) -> Result<(), String> {
    let twice = ["genesis", "statics", "order"].into_iter().find(|k| b.get("baseline").is_some() && b.get(*k).is_some());
    if let Some(k) = twice {
        return Err(format!("the bundle is damaged: it has a baseline and {k}"));
    }
    // (`baseline::unfold` makes it, of the entities.)
    if b.get("flying").is_some() {
        return Err("the bundle is damaged: it has a list of what is flying, which only a baseline tells".into());
    }
    // (What must be in them: `check_guidance`, `rules::load`.)
    if !b["rules"].is_object() {
        return Err("the bundle is damaged: it has no `rules`".into());
    }
    let travel = &b["travel"];
    // (What TypeScript makes of the ships is in a file of its own, for `derive_check`.)
    let old = [travel.get("spawnTemplates").map(|_| "travel.spawnTemplates"), travel.get("fighterTemplates").map(|_| "travel.fighterTemplates"),
        b.get("added").map(|_| "added"), b.get("missionShips").map(|_| "missionShips")];
    if let Some(what) = old.into_iter().flatten().next() {
        return Err(format!("the bundle is an old one: it has {what}, which the engine now makes itself (make it anew: ts_harness/split_bundle.mjs)"));
    }
    Ok(())
}

/// `e` of an entity of a baseline, whose components are a list: which one it is by its name, not by its place.
fn with_name(x: &Value, e: String) -> String {
    let at = e.strip_prefix("components.").and_then(|r| r.split_once(".1")).and_then(|(k, rest)| Some((x["components"].get(k.parse::<usize>().ok()?)?[0].as_str()?, rest)));
    at.map(|(name, rest)| format!("components.{name}{rest}")).unwrap_or(e)
}

/// `intake::check` of all that is loaded of `b`.
fn check_numbers(b: &mut Value) -> Result<(), String> {
    // What is as long as the room is full or old, and no table of a fixed size is made of: no more than its entries are bounded.
    let (mut room, mut wrong) = (Vec::new(), Vec::new());
    for path in ["/genesis/entities", "/statics", "/order", "/baseline/entities"] {
        let Some(l) = b.pointer_mut(path).map(Value::take) else { continue };
        for (k, x) in l.as_array().into_iter().flatten().enumerate() {
            // (An entity by its uuid, as every other reason has it.)
            if let Err(e) = crate::intake::check(x) {
                wrong.push(match x["uuid"].as_str() {
                    Some(uuid) => format!("{uuid}: {}", with_name(x, e)),
                    None => format!("{}.{k}.{e}", path[1..].replace('/', ".")),
                });
            }
        }
        room.push((path, l));
    }
    wrong.extend(crate::intake::check(b).err());
    if !wrong.is_empty() {
        return Err(crate::baseline::all(wrong));
    }
    for (path, l) in room {
        *b.pointer_mut(path).expect("it was there") = l;
    }
    Ok(())
}

/// `read_room`. What is wrong with one entity goes into `wrong`, and the load goes on; what the rest cannot do without is the error that ends it.
fn load_checked(b: &mut Value, data: &mut Data, wrong: &mut Vec<String>, dump: bool) -> Result<World, String> {
    data.instance = b["instance"].as_str().unwrap_or("").to_string();
    let inst = data.instance.clone();
    data.note_uuid_text(&inst);
    let armed = data.stage.is_armed();
    if armed {
        check_guidance(&b["rules"])?;
    }
    let joins = b.get("baseline").is_some();
    crate::baseline::unfold(b, data, wrong)?;
    let b = &*b;
    crate::rules::load(b, data)?;
    let g = &b["genesis"];
    let mut state = [0; 4];
    for (i, s) in state.iter_mut().enumerate() {
        *s = g["rng"][i].as_u64().and_then(|x| u32::try_from(x).ok()).ok_or("genesis.rng: not four u32s")?;
    }
    let mut rng = Random::new(0);
    rng.set_state(state);
    let t = &g["time"];
    let fixed_delta_ms = num(&b["fixedDeltaMs"], "fixedDeltaMs")?;
    // (60 or 30 ticks a second. Some systems do a thing once per so many ms gone by.)
    if !(fixed_delta_ms > 0.0 && fixed_delta_ms <= MAX_DELTA_MS && num(&t["delta_ms"], "delta_ms")? <= MAX_DELTA_MS) {
        return Err(format!("unsupported: a tick of {} ms (the last one: {})", fixed_delta_ms, t["delta_ms"]));
    }
    let mut world = World::new(
        Time {
            time: num(&t["time"], "time")?,
            delta_s: num(&t["delta_s"], "delta_s")?,
            delta_ms: num(&t["delta_ms"], "delta_ms")?,
            frame: crate::intake::whole(&t["frame"]).filter(|f| *f >= 0.0).ok_or("time.frame")?,
        },
        fixed_delta_ms,
        rng,
        g["idCounter"].as_u64().and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| format!("genesis.idCounter {} is no whole number up to {}", g["idCounter"], u32::MAX))?,
        0,
    );
    // Every genesis name is known before any entity is parsed, so a genesis
    // component may name a LATER entity (an NPC's target, aggressor or
    // WeaponState.target, ai stage).
    let genesis = g["entities"].as_array().ok_or("genesis.entities")?;
    // (Of a baseline alone, or a dump: nobody has fired yet in a genesis.)
    let flying = if joins || dump { b["flying"].as_array().map_or(&[][..], |f| f) } else { &[] };
    for ent in genesis.iter().chain(flying) {
        let name = ent["uuid"].as_str().ok_or("uuid")?;
        // (One whom the room named keeps that uuid, for its number may come again: a pilot comes back with a prize taken here
        // to a room that was opened anew. `World::insert`.)
        if data.intern_minted(name).map(|u| data.strangers.insert(name.to_string(), u)).is_none() {
            data.note_uuid_text(name);
            data.genesis_names.push(name.to_string());
        }
    }
    // (Of two under one name the first, as if looked through. `load_entity` refuses the other.)
    for (i, name) in data.genesis_names.iter().enumerate() {
        data.genesis_index.entry(name.clone()).or_insert(i as u32);
    }
    if data.stage.has_ai2() {
        // ... or a world entity: a miner that chose its rock on the genesis
        // tick turns to it (mineTarget, turnTo).
        for uuid in b["statics"].as_array().into_iter().flatten().filter_map(|s| s["uuid"].as_str()) {
            data.intern(uuid);
        }
    }
    // ... or a ship that has left: TS clears an id late, or never.
    for ent in genesis.iter().chain(flying).chain(b["statics"].as_array().into_iter().flatten()) {
        know_the_gone(&ent["components"], data);
    }
    if data.stage.has_ai() {
        crate::systems::npc::check_govts(data, genesis)?;
    }
    if data.stage.has_encounters() {
        crate::systems::encounters::load(b, data)?;
    }
    if data.stage.has_missions() { // missions track
        crate::systems::reputation::load(b, data)?;
    }
    for ent in genesis {
        let name = ent["uuid"].as_str().ok_or("uuid")?.to_string();
        let uuid = data.named(&name);
        let kind = match ent["kind"].as_str() {
            Some("ship") => Kind::Ship,
            other => return Err(format!("unsupported: entity {name} is of the kind {other:?}, which a room is not loaded with")),
        };
        if let Err(why) = load_entity(&mut world, data, uuid, kind, &name, ent) {
            wrong.push(why);
        } else if joins {
            let i = world.index_of(uuid).expect("just loaded");
            crate::systems::player::arrival::derive_rest(&mut world, data, i);
        }
    }
    for ent in flying {
        let name = ent["uuid"].as_str().ok_or("uuid")?.to_string();
        let uuid = data.named(&name);
        wrong.extend(crate::systems::in_flight::load(&mut world, data, uuid, &name, ent, dump).err());
    }
    if data.stage.has_player() {
        crate::systems::player::turned_away::load(b, &mut world, data)?;
    }
    crate::systems::travel::load_world_entities(b, &mut world, data, wrong)?;
    if data.stage.has_escorts() {
        // The spawn templates of the reinforcement flët come first: they can
        // mount bays.
        crate::systems::encounters::finish_load(b, data)?;
        crate::systems::bays::load(data);
        crate::systems::bays::check_genesis(&world, data)?;
    }
    // (What came in the tick of a baseline has what the next one gives it only then: `derive::provide_at` and the rest. So has
    // everything in a room that nobody has stepped, which is what a session's first input finds.)
    let provided = |w: &World, data: &Data| (dump || data.stage.has_player()).then(|| {
        let mut w = w.clone();
        crate::systems::derive::complete(&mut w, data);
        w
    });
    let whole = provided(&world, data);
    let whole = whole.as_ref().unwrap_or(&world);
    if armed {
        check_weapons_genesis(whole, data)?;
    }
    if data.stage.has_combat() {
        check_combat_genesis(whole, data)?;
    }
    if data.stage.has_encounters() && !data.stage.has_escorts() {
        crate::systems::encounters::finish_load(b, data)?;
    }
    if data.stage.has_ai() {
        crate::systems::npc::check_genesis(whole, data)?;
    }
    if data.stage.has_ship() {
        crate::systems::ship::check_genesis(whole, data)?;
    }
    if data.stage.has_ai2() {
        crate::systems::ai2::finish_load(b, &mut world, data)?;
    }
    if data.stage.has_player() {
        data.player.system_id = b["system"].as_str().unwrap_or("").to_string();
        crate::systems::player::nav::load_genesis(b, &mut world, data)?;
        crate::systems::player::check_genesis(provided(&world, data).as_ref().unwrap_or(&world), data)?;
    }
    if armed {
        check_weapons(&world, data)?;
    }
    crate::limits::check(&world, data)?;
    crate::flags::load(&mut world, data);
    if b["allFlags"] == true {
        world.flags.on(crate::flags::Flags::all(data.stage));
    }
    // (A table that genesis already overfills.)
    if let Some(what) = crate::fault::take() {
        return Err(what);
    }
    data.index_uuid_order();
    data.loading = false;
    data.for_good = crate::unused::for_good(data);
    crate::known::check_ships(b, &world, data, wrong)?;
    if !std::mem::take(&mut data.strangers).is_empty() {
        crate::unused::tidy(data, &world);
    }
    Ok(world)
}

/// One ship of a bundle, `ent` {name, components}: its components parsed and
/// put in `world` as `uuid`.
pub(crate) fn load_entity(world: &mut World, data: &mut Data, uuid: Uuid, kind: Kind, name: &str, ent: &Value)
    -> Result<(), String> {
    let comps = &ent["components"];
    let mut c = Components::new(kind);
    if let Some(ship) = comps.get("Ship") {
        let id = ship["id"].as_str().ok_or("Ship.id")?.to_string();
        let idx = ship_index(data, &id)?;
        c.ship = Some(idx as u32);
    }
    if let Some(v) = comps.get("MovementState") {
        c.movement = Some(parse_movement_state(v)?);
        if v["turnTo"].is_string() && !data.stage.has_ai() {
            return Err(format!("{}: MovementState.turnTo names a target uuid (NPC steering, \
                only the ai stage ports it)", name));
        }
    }
    if let Some(v) = comps.get("MovementPhysics") {
        c.physics = Some(parse_movement_physics(v)?);
    }
    let mut parts = ShipParts::EMPTY;
    parse_combat_components(comps, name, &mut c, &mut parts, data)?;
    if data.stage.has_ai() {
        crate::systems::npc::parse_genesis(comps, name, &mut c, &mut parts, data)?;
    }
    let ship_status = crate::systems::ship::parse_genesis(comps, name, &mut c, &mut parts, data)?;
    let unsupported = match data.stage {
        Stage::Flight => &[][..],
        Stage::Weapons => UNSUPPORTED_GENESIS,
        Stage::Combat => UNSUPPORTED_GENESIS_COMBAT,
        Stage::Ai => crate::systems::npc::UNSUPPORTED_GENESIS_AI,
        Stage::Travel => crate::systems::travel::UNSUPPORTED_GENESIS_TRAVEL,
        Stage::Combat2 => crate::systems::combat2::UNSUPPORTED_GENESIS_COMBAT2,
        Stage::Ship => crate::systems::ship::UNSUPPORTED_GENESIS_SHIP,
        Stage::Ai2 => crate::systems::ai2::UNSUPPORTED_GENESIS_AI2,
        Stage::Encounters => crate::systems::encounters::UNSUPPORTED_GENESIS_ENCOUNTERS,
        Stage::Escorts => crate::systems::escorts::UNSUPPORTED_GENESIS_ESCORTS,
        Stage::Player | Stage::PlayerEscorts => { // player track
            crate::systems::player::refuse_genesis(comps, name, data.stage)?;
            &[][..]
        }
        Stage::Missions => { // missions track
            crate::systems::missions::refuse_genesis(comps, name)?;
            &[][..]
        }
    };
    for n in unsupported {
        if comps.get(*n).is_some() {
            return Err(format!("unsupported in the {} stage: entity {} \
                has {} (its systems are not in the slice)", data.stage.name(), name, n));
        }
    }
    let own = (own_name(ent, c.ship, name, data)?, look(comps, c.ship, name, data)?);
    if world.index_of(uuid).is_some() {
        return Err(format!("{}: two entities of that uuid", name));
    }
    let parts = parts.moved(&mut data.spill, &mut world.ship_parts.spill);
    let idx = world.insert_with_parts(uuid, c, parts);
    crate::systems::ship::insert_status(world, idx, ship_status);
    if data.stage.has_combat2() {
        crate::systems::combat2::parse_genesis(world, idx, comps, name, data)?;
    }
    crate::systems::player_escorts::note_leaders(comps, data); // player-escorts-track hook
    if data.stage.has_escorts() {
        crate::systems::escorts::parse_genesis(world, idx, comps, name, ent["name"].is_string(), data)?;
    }
    if own != (None, None) {
        let s = crate::systems::escorts::escort_mut(world, idx);
        (s.name, s.look) = own;
    }
    if data.stage.has_player() {
        crate::systems::player::parse_genesis(world, idx, comps, name, data)?;
    }
    if data.stage.has_missions() {
        crate::systems::missions::parse_genesis(world, idx, comps, name, data)?;
    }
    if data.stage.has_player_escorts() { // player-escorts track
        crate::systems::player_escorts::parse_genesis(world, idx, comps, name, data)?;
    }
    Ok(())
}

/// The TS entity name, if it is another than the digest makes of the rest (`digest::name_parts`): a përs flies under its
/// own, a mission's ship under the one that the mission gives it, any other under its shïp's. (One launched from a bay has none.)
fn own_name(ent: &Value, ship: Option<u32>, name: &str, data: &mut Data) -> Result<Option<crate::reused::MissionText>, String> {
    let (Some(n), Some(ship)) = (ent["name"].as_str(), ship) else { return Ok(None) };
    let of = |on: bool, k: &str| ent["components"][k]["name"].as_str().filter(|_| on);
    let made = of(data.stage.has_encounters(), "PersComponent").or(of(data.stage.has_missions(), "MissionShipComponent"))
        .unwrap_or(&data.ship_names[ship as usize]);
    if n == made {
        return Ok(None);
    }
    if !data.stage.has_escorts() {
        return Err(format!("unsupported in the {} stage: {}: entity name {:?} is not its shïp's name {:?}", data.stage.name(), name, n, made));
    }
    Ok(Some(data.missions.intern(n)))
}

/// The shïp whose AnimationComponent it has, if that is not its own. (An Animation goes by its shïp's id.)
fn look(comps: &Value, ship: Option<u32>, name: &str, data: &Data) -> Result<Option<u32>, String> {
    let (Some(v), Some(ship)) = (comps.get("AnimationComponent"), ship) else { return Ok(None) };
    let of = |s: usize| &data.game_data["Ship"][&data.ship_ids[s]]["animation"];
    if of(ship as usize) == v {
        return Ok(None);
    }
    let Some(s) = v["id"].as_str().and_then(|id| ship_index(data, id).ok()).filter(|s| of(*s) == v) else {
        return Err(format!("unsupported: {} has AnimationComponent that is no shïp's of the data", name));
    };
    if !data.stage.has_escorts() {
        return Err(format!("unsupported in the {} stage: {} has AnimationComponent that is not its shïp's", data.stage.name(), name));
    }
    Ok(Some(s as u32))
}

/// The shïp's index in `Data::ship_ids`, for something that brings one.
pub(crate) fn ship_index(data: &Data, id: &str) -> Result<usize, String> {
    let i = data.ship_at(id).ok_or_else(|| format!("shïp {} is not in the data", id))?;
    data.hull_support[i].as_ref().map_or(Ok(i), |why| Err(why.clone()))
}

pub(crate) fn flag(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

pub(crate) fn num_or0(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

pub(crate) fn blind_spots(v: &Value) -> [bool; 3] {
    [flag(&v["front"]), flag(&v["sides"]), flag(&v["rear"])]
}

/// `GameTables::missing_weapon`.
pub(crate) fn missing_weapon() -> WeaponInfo {
    let w = serde_json::json!({ "name": "\u{0}missing", "exitType": "center", "ammoType": "unlimited" });
    parse_weapon("", &w, &Default::default()).expect("a wëap")
}

fn parse_weapon(id: &str, w: &Value, hulls: &crate::collision::HullData) -> Result<WeaponInfo, String> {
    let kind = match w["type"].as_str() {
        Some("ProjectileWeaponData") => WeaponType::Projectile,
        Some("BeamWeaponData") => WeaponType::Beam,
        Some("BayWeaponData") => WeaponType::Bay,
        _ => WeaponType::Other,
    };
    let guidance = match w["guidance"].as_str() {
        Some("unguided") => GuidanceKind::Unguided,
        Some("guided") => GuidanceKind::Guided,
        Some("turret") => GuidanceKind::Turret,
        Some("rocket") => GuidanceKind::Rocket,
        Some("frontQuadrant") => GuidanceKind::FrontQuadrant,
        Some("rearQuadrant") => GuidanceKind::RearQuadrant,
        Some("freefallBomb") => GuidanceKind::FreefallBomb,
        Some("pointDefense") => GuidanceKind::PointDefense,
        Some("pointDefenseBeam") => GuidanceKind::PointDefenseBeam,
        Some("beam") => GuidanceKind::Beam,
        Some("beamTurret") => GuidanceKind::BeamTurret,
        Some("bay") => GuidanceKind::Bay,
        _ => GuidanceKind::Other,
    };
    let exit_type = match w["exitType"].as_str() {
        Some("center") => ExitType::Center,
        Some("gun") => ExitType::Gun,
        Some("turret") => ExitType::Turret,
        Some("guided") => ExitType::Guided,
        Some("beam") => ExitType::Beam,
        other => return Err(format!("wëap {}: unknown exitType {:?}", id, other)),
    };
    let ammo = match &w["ammoType"] {
        Value::String(s) if s == "unlimited" => AmmoType::Unlimited,
        Value::Array(a) if a.len() == 2 && a[0] == "energy" =>
            AmmoType::Energy(num(&a[1], "ammoType energy")?),
        Value::Array(a) if a.len() == 2 && a[0] == "weapon" =>
            AmmoType::Weapon(a[1].as_str().ok_or("ammoType weapon id")?.to_string()),
        other => return Err(format!("wëap {}: unsupported ammoType {}", id, other)),
    };
    let p = &w["physics"];
    let seeker = &w["seeker"];
    let d = &w["damage"];
    let damage = Damage {
        shield: num_or0(&d["shield"]),
        armor: num_or0(&d["armor"]),
        ionization: num_or0(&d["ionization"]),
        ionization_color: num_or0(&d["ionizationColor"]),
        pass_through_shield: num_or0(&d["passThroughShield"]),
        knockback: num_or0(&d["knockback"]),
        disable_only: flag(&d["disableOnly"]),
    };
    let mut custom = Vec::new();
    let vulnerable_names: Vec<&str> = w["vulnerableTo"].as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect()).unwrap_or_default();
    let vulnerable_to = TypeSet::from_names(&vulnerable_names, &mut custom);
    let planet_type = flag(&w["planetType"]);
    // ProjectileWeaponEntry: {'normal'}, point defense {'pointDefense'},
    // planet-type {'planetType'} (last wins).
    let hit_types = TypeSet::from_names(&[if planet_type { "planetType" }
        else if guidance == GuidanceKind::PointDefense
            || guidance == GuidanceKind::PointDefenseBeam { "pointDefense" } else { "normal" }], &mut custom);
    if !custom.is_empty() {
        return Err(format!("wëap {}: unknown collision types {:?}", id, custom));
    }
    let base_image = &w["animation"]["images"]["baseImage"];
    let hull_template = base_image["id"].as_str().and_then(|sheet| hulls.template_index(sheet));
    let anim_frames = if base_image["frames"].is_object() {
        Some(AnimFrames::from_json(&base_image["frames"])?)
    } else {
        None
    };
    Ok(WeaponInfo {
        id: id.to_string(),
        name: w["name"].as_str().ok_or_else(|| format!("wëap {}: no name", id))?.to_string(),
        kind,
        guidance,
        accuracy: num_or0(&w["accuracy"]),
        ammo,
        burst_count: num_or0(&w["burstCount"]),
        burst_reload: num_or0(&w["burstReload"]),
        reload: num_or0(&w["reload"]),
        fire_simultaneously: flag(&w["fireSimultaneously"]),
        exit_type,
        fires_from_closest_to_target: flag(&w["firesFromClosestToTarget"]),
        fires_at_fixed_angle: flag(&w["firesAtFixedAngle"]),
        cant_fire_until_shot_expires: flag(&w["cantFireUntilShotExpires"]),
        npc_cant_use: flag(&w["npcCantUse"]),
        dont_fire_at_fast_ships: flag(&w["dontFireAtFastShips"]),
        one_ammo_per_burst: flag(&w["oneAmmoPerBurst"]),
        shot_duration: num_or0(&w["shotDuration"]),
        shot_speed: num_or0(&w["shotSpeed"]),
        speed: num_or0(&p["speed"]),
        acceleration: num_or0(&p["acceleration"]),
        turn_rate: num_or0(&p["turnRate"]),
        shield: num_or0(&p["shield"]),
        shield_recharge: num_or0(&p["shieldRecharge"]),
        armor: num_or0(&p["armor"]),
        armor_recharge: num_or0(&p["armorRecharge"]),
        turret_blind_spots: blind_spots(&w["turretBlindSpots"]),
        vulnerable_to_pd: w["vulnerableTo"].as_array()
            .is_some_and(|a| a.iter().any(|v| v == "pointDefense")),
        exclusive: flag(&w["exclusive"]),
        destroy_ship_when_firing: flag(&w["destroyShipWhenFiring"]),
        cant_fire_while_ionized: flag(&w["cantFireWhileIonized"]),
        fire_while_cloaked: flag(&w["fireWhileCloaked"]),
        has_submunitions: w["submunitions"].as_array().is_some_and(|a| !a.is_empty()),
        detonate_when_shot_expires: flag(&w["detonateWhenShotExpires"]),
        jam_vulnerabilities: [0, 1, 2, 3].map(|i| num_or0(&w["jamVulnerabilities"][i])),
        seeker: SeekerFlags {
            // (Seeker 0x0001: GameTables::pass_over_asteroids.)
            decoyed_by_asteroids: flag(&seeker["decoyedByAsteroids"]),
            confused_by_interference: flag(&seeker["confusedByInterference"]),
            turns_away_if_jammed: flag(&seeker["turnsAwayIfJammed"]),
            attack_parent_if_jammed: flag(&seeker["attackParentIfJammed"]),
        },
        damage,
        decay: num_or0(&w["decay"]),
        prox_radius: num_or0(&w["proxRadius"]),
        prox_safety: num_or0(&w["proxSafety"]),
        prox_hit_all: flag(&w["proxHitAll"]),
        blast_radius: num_or0(&w["blastRadius"]),
        blast_hurts_firing_ship: flag(&w["blastHurtsFiringShip"]),
        vulnerable_to,
        hit_types,
        hull_template,
        anim_frames,
        submunitions: Vec::new(),
        beam: crate::systems::beams::parse_beam(w)?,
        sound: w["sound"].as_str().filter(|s| !s.is_empty()).map(Into::into),
        loop_sound: w["loopSound"].as_bool(),
    })
}

/// wëap `submunitions` (combat2), resolved once every wëap is parsed.
/// Submunitions a wëap has, and of each at once. Each is a shot, and `weaponEffectiveReach` goes through the whole
/// tree of them, five deep.
const MAX_SUBMUNITION_KINDS: f64 = 16.0;
const MAX_SUBMUNITIONS: f64 = 1024.0;

fn parse_submunitions(data: &mut GameTables) -> Result<(), String> {
    for wi in 0..data.weapons.len() {
        let id = data.weapons[wi].id.clone();
        let Some(subs) = data.game_data["Weapon"][&id]["submunitions"].as_array().cloned() else { continue };
        let mut out = Vec::new();
        crate::intake::count(subs.len() as f64, MAX_SUBMUNITION_KINDS, "submunitions of a wëap")?;
        for sub in &subs {
            let sid = sub["id"].as_str().ok_or_else(|| format!("wëap {}: submunition without id", id))?;
            let Some(weapon) = data.named_weapon(&format!("submunition of wëap {}", id), sid)? else { continue };
            out.push(Submunition {
                weapon,
                count: crate::intake::count(num(&sub["count"], "submunition count")?, MAX_SUBMUNITIONS, "submunitions at once")?,
                theta: num(&sub["theta"], "submunition theta")?,
                limit: if sub["limit"].is_null() { 0.0 } else { num(&sub["limit"], "submunition limit")? }, // (`?? 0`)
                fire_at_nearest: sub["fireAtNearest"].as_bool().ok_or("submunition fireAtNearest")?,
                sub_if_expire: sub["subIfExpire"].as_bool().ok_or("submunition subIfExpire")?,
            });
        }
        data.weapons[wi].submunitions = out;
    }
    Ok(())
}

/// Typed tables from the bundle's game data (sorted by id, the order the
/// harness writes them).
pub(crate) fn parse_game_data(b: &Value, data: &mut GameTables) -> Result<(), String> {
    if let Some(ws) = data.game_data["Weapon"].as_object() {
        for id in crate::systems::weapons::js_keys(ws) {
            let w = parse_weapon(id, &ws[id], &data.hulls)?;
            data.weapons.push(w);
        }
        parse_submunitions(data)?;
    }
    if let Some(os) = data.game_data["Outfit"].as_object() {
        for id in crate::systems::weapons::js_keys(os) {
            data.outfits.push(OutfitInfo {
                id: id.clone(),
                // (TS asks `if (outfit.ammoFor)`: "" is none.)
                ammo_for: os[id]["ammoFor"].as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()),
            });
        }
    }
    crate::systems::ship::load(data)?;
    crate::systems::hulls::load(b, data)?;
    crate::systems::player::outfits::load(b, data)
}

/// That the bundle has what its own records need: the hulls of every sprite sheet they
/// name, the limits of what they fire. (Its maker puts all of it in: a bundle without is this
/// peer's own error, and no reason to drop what the others take. NO_PANIC.md.)
pub(crate) fn check_whole(data: &GameTables) -> Result<(), String> {
    if !data.stage.has_combat2() {
        return Ok(());
    }
    for kind in ["Ship", "Weapon"] {
        for (id, r) in data.game_data[kind].as_object().into_iter().flatten() {
            if let Some(sheet) = r["animation"]["images"]["baseImage"]["id"].as_str().filter(|s| data.hulls.template_index(s).is_none()) {
                return Err(format!("bundle has no hulls of sprite sheet {}, which {} {} names", sheet, kind, id));
            }
        }
    }
    Ok(())
}

/// Resources the weapons stage reads (written by ts_harness/scene_world.mjs makeBundle; the room rules: crate::rules).
fn check_guidance(r: &Value) -> Result<(), String> {
    // guidance.ts MissileGuidanceMode: only 'simple' (zeroOrderGuidance) is
    // ported; 'smart' (firstOrderWithFallback) is not exercised by a scene.
    match r["missileGuidance"].as_str() {
        Some("simple") => Ok(()),
        None if r["missileGuidance"].is_null() => Err("the bundle is damaged: it has no rules.missileGuidance".into()),
        None => Err(format!("the bundle is damaged: rules.missileGuidance is {}", r["missileGuidance"])),
        other => Err(format!("unsupported in the weapons stage: MissileGuidanceResource mode {:?} \
            (only 'simple' is ported)", other)),
    }
}

fn exit_list(v: &Value, what: &str) -> Result<ExitList, String> {
    let a = v.as_array().ok_or_else(|| format!("exitPoints.{}", what))?;
    if a.len() > MAX_EXIT_POINTS {
        return Err(format!("exitPoints.{}: more than {} points", what, MAX_EXIT_POINTS));
    }
    let mut l = ExitList { len: a.len(), ..Default::default() };
    for (i, p) in a.iter().enumerate() {
        for k in 0..3 {
            l.points[i][k] = num(&p[k], "exit point")?;
        }
    }
    Ok(l)
}

fn pair(v: &Value, what: &str) -> Result<[f64; 2], String> {
    Ok([num(&v[0], what)?, num(&v[1], what)?])
}

fn parse_exit_points(v: &Value) -> Result<ExitPoints, String> {
    Ok(ExitPoints {
        gun: exit_list(&v["gun"], "gun")?,
        turret: exit_list(&v["turret"], "turret")?,
        guided: exit_list(&v["guided"], "guided")?,
        beam: exit_list(&v["beam"], "beam")?,
        up_compress: pair(&v["upCompress"], "upCompress")?,
        down_compress: pair(&v["downCompress"], "downCompress")?,
    })
}

pub(crate) fn pairs<'a>(v: &'a Value, what: &str) -> Result<&'a Vec<Value>, String> {
    let rows = v.as_array().ok_or_else(|| format!("{}: expected [key, value] pairs", what))?;
    // (A Map has each key once.)
    let mut seen = std::collections::BTreeSet::new();
    match rows.iter().filter_map(|r| r[0].as_str()).find(|k| !seen.insert(*k)) {
        Some(k) => Err(format!("{}: {} twice", what, k)),
        None => Ok(rows),
    }
}

/// Where a component holds the uuid of another entity. (Those of `player_escorts` and of a mission's ship
/// take any name themselves.)
const SAID: &[(&str, &[&str])] = &[
    ("AssistingComponent", &["client"]),
    ("Autopilot", &["target"]),
    ("Boarded", &["boarder"]),
    ("Boarding", &["target"]),
    ("DamageAttribution", &["root", "disableChargedTo"]),
    ("DefenseFleet", &["demanders"]),
    ("EscortCommand", &["target", "named"]),
    ("FiringGroup", &["group"]),
    ("FormationComponent", &["leader"]),
    ("JumpSequence", &["follows"]),
    ("MovementState", &["turnTo"]),
    ("NpcComponent", &["aggressor", "destination", "laneEnd", "boardTarget", "scanTarget", "scanLast", "scanSatOn", "mineTarget", "reachedAggressor", "pacifiedFrom", "strayFrom"]),
    ("PlanetTargetComponent", &["target", "cleared", "requested"]),
    ("ReinforcementCall", &["caller", "victim"]),
    ("SentHail", &["to"]),
    ("StellarDefender", &["planet", "player"]),
    ("TargetComponent", &["target"]),
];

/// The uuids that `comps` says, of entities that may be gone.
fn uuids_said<'a>(comps: &'a Value, all: &mut Vec<&'a str>) {
    for (component, fields) in SAID {
        let Some(c) = comps.get(component) else { continue };
        for v in fields.iter().filter_map(|f| c.get(f)) {
            all.extend(v.as_str().into_iter().chain(v.as_array().into_iter().flatten().filter_map(|v| v.as_str())));
        }
    }
    let rows = |c: &str| comps.get(c).and_then(|v| v.as_array()).into_iter().flatten();
    all.extend(rows("AggressionComponent").filter_map(|e| e[0].as_str()));
    all.extend(rows("WeaponsStateComponent").filter_map(|e| e[1]["target"].as_str()));
    all.extend(rows("WeaponsComponent").filter_map(|e| e[1]["lastShot"].as_str()));
    crate::systems::in_flight::uuids_said(comps, all);
}

/// Makes the names of `uuids_said` known until the end of the load: what nobody has then is freed.
pub(crate) fn know_the_gone(comps: &Value, data: &mut Data) {
    let mut said = Vec::new();
    uuids_said(comps, &mut said);
    for uuid in said {
        data.know(uuid);
    }
}

/// Nobody is called "", nor is the ship `uuid`, nor whom it belongs to: TS takes that for no name in one place and for somebody's in another.
pub(crate) fn check_names_said(uuid: &str, comps: &Value, who: &str) -> Result<(), String> {
    let mut said = vec![uuid];
    // (Whose it is: whom it turns to, follows or attacks one day.)
    let whose = [("Owner", "owner"), ("PlayerEscort", "player"), ("PlayerEscort", "parent"), ("MissionShipComponent", "owner")];
    said.extend(whose.iter().map(|(c, f)| &comps[*c][*f]).chain([&comps["Source"]]).filter_map(Value::as_str));
    uuids_said(comps, &mut said);
    match said.contains(&"") {
        true => Err(format!("unsupported: {} names an entity \"\"", who)),
        false => Ok(()),
    }
}

pub(crate) fn genesis_uuid(data: &Data, v: &Value, what: &str) -> Result<Option<Uuid>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) => data.parse_uuid(s).map(Some)
            .ok_or_else(|| format!("{}: unknown uuid {}", what, s)),
        other => Err(format!("{}: expected a uuid, got {}", what, other)),
    }
}

/// Components the weapons stage reads beyond flight, from a genesis entity, a template or a ship that comes in. (Whom
/// they name is known by now: everybody in the bundle, and those who are gone, by `uuids_said`.)
pub(crate) fn parse_combat_components(comps: &Value, name: &str, c: &mut Components, parts: &mut ShipParts,
    data: &mut Data) -> Result<(), String> {
    if let Some(v) = comps.get("ProjectileFireTime") {
        c.create_time = Some(num(v, "ProjectileFireTime")?);
    }
    for (key, slot) in [("Shield", &mut c.shield), ("Armor", &mut c.armor)] {
        if let Some(v) = comps.get(key) {
            *slot = Some(parse_stat(v)?);
        }
    }
    if let Some(v) = comps.get("ShipExplodingComponent") {
        c.exploding = Some(v.as_f64().ok_or_else(|| format!("{name}: ShipExplodingComponent {v}"))?);
    }
    if comps.get("DeathAIComponent").is_some() {
        c.death_ai = true;
    }
    if let Some(v) = comps.get("CollisionVulnurability") {
        let mut custom = Vec::new();
        let names: Vec<&str> = v["vulnerableTo"].as_array().ok_or("vulnerableTo")?
            .iter().filter_map(|x| x.as_str()).collect();
        c.vulnerable_to = Some(TypeSet::from_names(&names, &mut custom));
        if !custom.is_empty() {
            return Err(format!("{}: unknown collision types {:?}", name, custom));
        }
    }
    if let Some(v) = comps.get("AnimationComponent") {
        let base_image = &v["images"]["baseImage"];
        if base_image["frames"].is_object() {
            c.anim_frames = Some(AnimFrames::from_json(&base_image["frames"])?);
        }
        c.anim_template = base_image["id"].as_str().and_then(|sheet| data.hulls.template_index(sheet));
        if let Some(t) = c.anim_template {
            data.hulls.check_frames(t, c.anim_frames).map_err(|e| format!("{}: {}", name, e))?;
        }
    }
    if comps.get("HitboxHullComponent").is_some() {
        // The hull of the AnimationComponent's sprite sheet (HitboxProvider:
        // hullFromAnimation). Its genesis pose is not read: every tick
        // re-poses it (UpdateHitboxHullSystem) before CollisionSystem, and
        // the fuse reads only its radius.
        let t = c.anim_template.ok_or_else(|| format!("{}: HitboxHull without a hull template \
            for its AnimationComponent", name))?;
        c.hitbox = Some(Hull::sheet(t));
    }
    if let Some(v) = comps.get("AnimationComponent") {
        c.animation = Some(intern_exit_points(&v["exitPoints"], &mut data.animations).map_err(|e| format!("{name}: AnimationComponent.{e}"))?);
    }
    if let Some(v) = comps.get("TargetComponent") {
        c.target = Some(genesis_uuid(data, &v["target"], "TargetComponent.target")?);
    }
    parse_weapons(comps, name, data, parts)?;
    if let Some(v) = comps.get("OutfitsStateComponent") {
        let entries = pairs(v, "OutfitsStateComponent")?;
        let mut o = Vec::with_capacity(entries.len());
        for e in entries {
            let id = e[0].as_str().ok_or("OutfitsState key")?;
            // (Out of a save that was made with a plug-in that is not here any more. The player may see it, so the sentence comes first.)
            let whose = if comps.get("PlayerEscort").is_some() { "An escort" } else { "A ship" };
            let why = |why: String| format!("{whose} carries an outfit that isn't in this game's data ({})", why.trim_start_matches("unsupported: "));
            if let Some(k) = data.named_outfit(name, id).map_err(why)? {
                crate::systems::player::outfits::bring(data, k).map_err(|e| format!("{name}: {e}"))?;
                o.push((k, num(&e[1]["count"], "outfit count")?));
            }
        }
        parts.outfits = Some(Outfits::from_slice(&o, &mut data.spill.counts));
    }
    if let Some(v) = comps.get("JammingComponent") {
        let a = v.as_array().filter(|a| a.len() == 4)
            .ok_or_else(|| format!("{}: JammingComponent is not [number x4]", name))?;
        let mut jamming = [0.0; 4];
        for (to, x) in jamming.iter_mut().zip(a) {
            *to = x.as_f64().ok_or_else(|| format!("{}: JammingComponent entry is not a number", name))?;
        }
        parts.jamming = Some(jamming);
    }
    Ok(())
}

/// Components that would change what the weapons stage does but whose
/// systems are not in the slice. A genesis entity carrying one fails to load.
const UNSUPPORTED_GENESIS: &[&str] = &[
    "ControlledBy",            // a pilot's ship: not an AI (isAi), aggression records
    "NpcComponent",            // provokeGuidedLock writes npc.aggressor
    "Owner", "FiringGroup", "GovtComponent", // firing-group / govt stamping
    "DisabledComponent", "FoldState", "ShipExplodingComponent",
    "CloakActiveComponent", "IsIonizedComponent", "JumpSequence",
    "DamageAttribution",       // DisableCreditSystem would act
    "Planet",
];

/// The combat stage's genesis refusals: the weapons stage's, minus what the
/// combat stage ports (Disabled/Exploding are still refused AT GENESIS:
/// they only arise mid-run), plus what would change a hit.
const UNSUPPORTED_GENESIS_COMBAT: &[&str] = &[
    "ControlledBy", "NpcComponent", "Owner", "FiringGroup", "GovtComponent",
    "DisabledComponent", "FoldState", "ShipExplodingComponent",
    "CloakActiveComponent", "IsIonizedComponent", "JumpSequence",
    "DamageAttribution", "Planet",
    "ImmuneToPlayer",          // immuneToPlayerPassesThrough
    "StellarDefender",         // never disabled
    "Ionization",              // DamageSystem's ionization branch
    "HurtboxHullComponent",    // a ship that hurts on contact
    "Asteroid", "DecoyTargetComponent", "VulnerableToPD", "ShipExplosion",
];

/// An AnimationComponent's exit points, interned in `all` (`Data::animations`, or the data's own).
pub(crate) fn intern_exit_points(v: &Value, all: &mut Vec<ExitPoints>) -> Result<u16, String> {
    let ep = parse_exit_points(v)?;
    Ok(match all.iter().position(|a| *a == ep) {
        Some(i) => i,
        None => { all.push(ep); all.len() - 1 }
    } as u16)
}

/// The WeaponsState / WeaponsComponent of a genesis ship, or of an armed
/// stellar (ai2 stage: crate::systems::ai2::stellar::load_weapon).
pub(crate) fn parse_weapons(comps: &Value, name: &str, data: &mut Data, parts: &mut ShipParts) -> Result<(), String> {
    if let Some(v) = comps.get("WeaponsStateComponent") {
        let entries = pairs(v, "WeaponsStateComponent")?;
        let mut ws = Vec::with_capacity(entries.len());
        for e in entries {
            let id = e[0].as_str().ok_or("WeaponsState key")?;
            // (One that the data lack is kept: it never fires.)
            let known = data.weapon_index(id);
            let weapon = known.or(data.missing_weapon).ok_or_else(|| format!("{}: no such wëap {}", name, id))?;
            let s = &e[1];
            // WeaponState.target: written only by NPC fire control (ai stage).
            let target = genesis_uuid(data, &s["target"], "WeaponState.target")?;
            if target.is_some() && !data.stage.has_ai() {
                return Err(format!("{}: WeaponState.target at genesis is unsupported \
                    (only AI fire control writes it)", name));
            }
            ws.push(WeaponSlot {
                weapon,
                count: num(&s["count"], "WeaponState.count")?,
                firing: s["firing"].as_bool().ok_or("WeaponState.firing")?,
                fire_group: match s["fireGroup"].as_str() {
                    Some("primary") => FireGroup::Primary,
                    Some("secondary") => FireGroup::Secondary,
                    Some("pointDefense") => FireGroup::PointDefense,
                    // (A stellar has none, makePlanet: {count, firing}; nor may an old save.)
                    None if s["fireGroup"].is_null() => FireGroup::Absent,
                    None => return Err(format!("{}: fireGroup {}", name, s["fireGroup"])),
                    Some(_) => FireGroup::Other,
                },
                last_fired: s["lastFired"].as_f64(),
                statics: crate::digest::intern_weapon_state_static(s, known.is_none().then(|| data.lacking.number(id.to_string())), data)?,
                target,
            });
        }
        parts.weapons_state = Some(WeaponsState::from_slice(&ws, &mut data.spill.weapons));
    }
    if let Some(v) = comps.get("WeaponsComponent") {
        let entries = pairs(v, "WeaponsComponent")?;
        let ws = parts.state_in(&data.spill).map(|ws| ws.to_vec())
            .ok_or_else(|| format!("{}: WeaponsComponent without WeaponsState", name))?;
        // A ship disabled since before its first WeaponsSystem visit has none
        // yet (a starts-disabled gövt's, ai2 stage).
        if entries.is_empty() && !ws.is_empty() && !data.stage.has_ai2() {
            return Err(format!("{}: WeaponsComponent is empty", name));
        }
        // The slot alignment WeaponsLocal relies on (see its doc). In TS the entries lie as they were first asked for, which nothing goes by.
        let ids: Vec<&str> = ws.iter().map(|s| data.weapon_id(s)).collect();
        // A fighter that docks after its bay is gone (bay_plugin.ts `dockFighter`) leaves a clock for it. No wëap reads that one, and a
        // bay that is mounted again starts a new one, as all clocks do; so it is not kept, here and in `bays::dock_fighter`. (Of a wëap that
        // the data lack nothing says that it was a bay; but none of them ever fires, so nothing else gives one a clock.)
        let left = |e: &Value| e[0].as_str().is_some_and(|id| data.weapon_index(id).is_none_or(|w| data.weapons[w as usize].kind == WeaponType::Bay))
            && e[1]["lastFired"].is_number() && e[1]["lastShot"].is_null() && e[1]["burstCount"].as_f64() == Some(0.0) && e[1]["exitIndex"].as_f64() == Some(0.0)
            && e[1]["reloadingBurst"] == false && e[1]["wasFiring"] == false;
        let (entries, others): (Vec<&Value>, Vec<&Value>) = entries.iter().partition(|e| e[0].as_str().is_some_and(|id| ids.contains(&id)));
        if let Some(e) = others.iter().find(|e| !left(e)) {
            return Err(format!("{}: WeaponsComponent has {}, which WeaponsState has not", name, e[0]));
        }
        let mut wl = Vec::with_capacity(ids.len());
        for id in ids.iter().filter(|_| !entries.is_empty()) {
            // (Some may have none yet: `WeaponLocal::absent`.)
            let Some(e) = entries.iter().find(|e| e[0].as_str() == Some(*id)) else {
                wl.push(WeaponLocal { absent: true, ..Default::default() });
                continue;
            };
            let s = &e[1];
            wl.push(WeaponLocal {
                last_fired: num(&s["lastFired"], "lastFired")?,
                burst_count: num(&s["burstCount"], "burstCount")?,
                reloading_burst: s["reloadingBurst"].as_bool().ok_or("reloadingBurst")?,
                was_firing: s["wasFiring"].as_bool().ok_or("wasFiring")?,
                exit_index: num(&s["exitIndex"], "exitIndex")?,
                last_shot: genesis_uuid(data, &s["lastShot"], "lastShot")?, absent: false,
            });
        }
        parts.weapons_local = Some(WeaponsLocal::from_slice(&wl, &mut data.spill.locals));
    }
    Ok(())
}

/// Load-time checks for the combat stage.
pub(crate) fn check_combat_genesis(world: &World, data: &Data) -> Result<(), String> {
    for e in &world.entities {
        let Some(ship) = e.c.ship else { continue };
        let name = data.format_uuid(e.uuid);
        // (A mission ship in hyperspace has no hull until it arrives.)
        if e.c.shield.is_none() || e.c.armor.is_none() || (e.c.hitbox.is_none() && e.c.movement.is_some())
            || e.c.vulnerable_to.is_none() || e.c.anim_frames.is_none() {
            return Err(format!("{}: the ship lacks Shield/Armor/HitboxHull/\
                CollisionVulnerability/animation frames (the slice's providers did not run?)", name));
        }
        if !e.c.death_ai && e.c.player.is_none() { // player track
            return Err(format!("{}: the ship lacks DeathAIComponent (the harness gives \
                every puppet one; PlayerDeathSystem is not in the slice)", name));
        }
        // A damaging explosion can kill an armored shot, which only the
        // combat2 stage's ProjectileDeathSystem removes.
        let mass = data.ship_mass[ship as usize];
        let explosion = crate::systems::combat::ship_explosion_damage(mass);
        if !data.stage.has_combat2()
            && (explosion.shield != 0.0 || explosion.armor != 0.0 || explosion.knockback != 0.0) {
            return Err(format!("unsupported in the {} stage: shïp {} (mass {}) would explode with damage \
                (ProjectileDeathSystem: combat2 stage only)",
                data.stage.name(), data.ship_ids[ship as usize], mass));
        }
    }
    Ok(())
}

/// Load-time checks for the weapons stage: every ship is a puppet the slice
/// can run.
pub(crate) fn check_weapons_genesis(world: &World, data: &Data) -> Result<(), String> {
    for e in &world.entities {
        if e.c.kind != Kind::Ship {
            continue;
        }
        let name = data.format_uuid(e.uuid);
        if e.c.animation.is_none() || e.c.target.is_none() || e.c.create_time.is_none() {
            return Err(format!("{}: the ship lacks AnimationComponent/TargetComponent/\
                ProjectileFireTime (the slice's providers did not run?)", name));
        }
        let p = world.parts(&e.c).unwrap_or(&ShipParts::EMPTY);
        if p.outfits.is_some() && p.weapons_state.is_none() {
            return Err(format!("{}: OutfitsState without WeaponsState", name));
        }
        if p.weapons_state.is_some() && p.weapons_local.is_none() {
            return Err(format!("{}: WeaponsState without WeaponsComponent", name));
        }
    }
    Ok(())
}

/// Refuses the bundle if a wëap uses what is not ported, on anything that is
/// there: the genesis ships and stellars. (What else comes without an input is
/// refused where its template is made, `spawn::push_template`, and a përs' gift by `limits::check`.)
fn check_weapons(world: &World, data: &mut Data) -> Result<(), String> {
    for e in &world.entities {
        if let Some(p) = world.parts(&e.c) {
            check_ship_weapons(data, p, world.spill()).map_err(|m| format!("{}: {}", data.format_uuid(e.uuid), m))?;
        }
    }
    Ok(())
}

/// The verdicts of `outfit_support` and `stock_support`, once all that checks them is in.
pub(crate) fn note_support(data: &mut GameTables) {
    data.outfit_unread = data.outfit_support.clone();
    for o in 0..data.outfits.len() {
        if data.outfit_support[o].is_none() {
            data.outfit_support[o] = mounted_by(data, &data.outfit_support, data.outfit_mounts[o].weapons.iter().map(|w| w.0)).err();
        }
    }
    // (An oütf's verdict has its wëaps, and their fighters'.)
    data.stock_support = (0..data.ship_ids.len()).map(|s| data.ship_stock[s].iter().find_map(|o| data.outfit_support[o.0 as usize].as_ref())
        .map(|why| format!("shïp {}: {}", data.ship_ids[s], why))).collect();
}

/// The wëaps shïp `hull` mounts as it is sold.
pub(crate) fn stock_weapons(data: &GameTables, hull: u32) -> impl Iterator<Item = u16> + '_ {
    data.ship_stock[hull as usize].iter().filter(|o| o.1 > 0.0).flat_map(|o| &data.outfit_mounts[o.0 as usize].weapons).map(|w| w.0)
}

/// `check_mounted` on what a ship (or a stellar) with these parts mounts: the
/// one check of every ship there is, however it comes into the room.
pub(crate) fn check_ship_weapons(data: &Data, p: &ShipParts, spill: &crate::spill::Spill) -> Result<(), String> {
    check_outfits(data, p.outfits_in(spill).into_iter().flatten().map(|o| o.0))?;
    check_mounted(data, p.state_in(spill).into_iter().flatten().map(|s| s.weapon).filter(|&w| !data.is_missing(w)))
}

/// Refuses what brings any of `outfits`, if one of them cannot be read or mounts what is not ported. Whoever reads what an
/// oütf mounts (`outfit_mounts`) for something that is to have it asks here: a mount that cannot be read is
/// not in that table, only in `outfit_support`.
pub(crate) fn check_outfits(data: &Data, outfits: impl IntoIterator<Item = u16>) -> Result<(), String> {
    outfits_by(data.outfit_verdicts(), outfits)
}

/// `check_outfits`, by the verdicts `support`.
fn outfits_by(support: &[Option<String>], outfits: impl IntoIterator<Item = u16>) -> Result<(), String> {
    for o in outfits {
        if let Some(why) = support.get(o as usize).and_then(|w| w.as_ref()) {
            return Err(why.clone());
        }
    }
    Ok(())
}

/// Refuses `mounted` if any of them, or of what it can put in the world (its
/// submunitions, its bay's fighters and all of theirs), uses what is not ported.
pub(crate) fn check_mounted(data: &Data, mounted: impl IntoIterator<Item = u16>) -> Result<(), String> {
    mounted_by(data, data.outfit_verdicts(), mounted)
}

/// `check_mounted`, by the verdicts `support` on the oütfs.
pub(crate) fn mounted_by(data: &GameTables, support: &[Option<String>], mounted: impl IntoIterator<Item = u16>) -> Result<(), String> {
    let mut seen: Vec<u16> = mounted.into_iter().collect();
    let mut k = 0;
    while k < seen.len() {
        let w = seen[k];
        k += 1;
        validate_weapon_tree(data, w)?;
        if data.weapons[w as usize].kind == WeaponType::Bay {
            let id = &data.weapons[w as usize].id;
            let fighter = data.weapon_mounts[w as usize].fighter.ok_or_else(|| format!("bay {}: no such shïp", id))?;
            if let Some(why) = &data.hull_support[fighter as usize] {
                return Err(why.clone());
            }
            outfits_by(support, data.ship_stock[fighter as usize].iter().map(|o| o.0))
                .map_err(|why| format!("shïp {}: {}", data.ship_ids[fighter as usize], why))?;
            for w in stock_weapons(data, fighter) {
                if !seen.contains(&w) {
                    seen.push(w);
                }
            }
        }
    }
    Ok(())
}

/// `validate_weapon` on a mounted wëap and on every wëap its submunitions
/// (recursively) can spawn; a submunition must be no bay, and a
/// bundle with submunitions must carry the room's family budget.
///
/// Every wëap that can come into the room passes here (`check_mounted`), so none
/// needs what the bundle does not have when a shot of it is made or a beam
/// starts: the hulls of its sprite sheet, the room's beam limits, a parsed
/// submunition list. The chain has at most as many as the shots' counts of
/// them hold.
pub(crate) fn validate_weapon_tree(data: &GameTables, root: u16) -> Result<(), String> {
    let mut seen = vec![root];
    let mut returns = false;
    let mut k = 0;
    while k < seen.len() {
        let w = &data.weapons[seen[k] as usize];
        validate_weapon(w, data.stage)?;
        if let Some(why) = data.weapon_mounts.get(seen[k] as usize).and_then(|m| m.refused.as_ref()) {
            return Err(why.clone());
        }
        if w.kind == WeaponType::Projectile && data.stage.has_combat() {
            let (Some(frames), Some(t)) = (w.anim_frames, w.hull_template) else {
                return Err(format!("unsupported: wëap {} has no {} (TS throws a CacheMissError)", w.id,
                    if w.anim_frames.is_none() { "animation frames" } else { "sprite sheet" }));
            };
            data.hulls.check_frames(t, Some(frames)).map_err(|e| format!("wëap {}: {}", w.id, e))?;
        }
        for sub in &w.submunitions {
            if data.weapons[sub.weapon as usize].kind == WeaponType::Bay {
                return Err(format!("unsupported in the {} stage: wëap {} submunitions into a bay, wëap {}",
                    data.stage.name(), w.id, data.weapons[sub.weapon as usize].id));
            }
            returns |= sub.weapon == root;
            if !seen.contains(&sub.weapon) {
                seen.push(sub.weapon);
            }
        }
        k += 1;
    }
    crate::limits::submunition_kinds(&data.weapons[root as usize].id, seen.len() - usize::from(!returns))
}

/// Refuses a wëap feature the stage does not port.
pub fn validate_weapon(w: &WeaponInfo, stage: Stage) -> Result<(), String> {
    let bad = |what: &str| Err(format!("unsupported in the {} stage: wëap {} uses {}", stage.name(), w.id, what));
    if w.kind == WeaponType::Beam && stage.has_combat2() {
        crate::systems::beams::validate_beam(w)?;
    } else if w.kind == WeaponType::Bay && stage.has_escorts() {
        crate::systems::bays::validate_bay(w)?;
    } else if w.kind != WeaponType::Projectile {
        return bad(&format!("weapon type {:?} (bays: escorts stage only; beams: combat2 stage only)", w.kind));
    }
    match w.guidance {
        GuidanceKind::Unguided | GuidanceKind::Guided | GuidanceKind::Turret
        | GuidanceKind::Rocket | GuidanceKind::FrontQuadrant | GuidanceKind::RearQuadrant
        | GuidanceKind::FreefallBomb => {}
        GuidanceKind::PointDefense if stage.has_combat2() => {}
        GuidanceKind::Bay if stage.has_escorts() && w.kind == WeaponType::Bay => {}
        GuidanceKind::Beam | GuidanceKind::BeamTurret | GuidanceKind::PointDefenseBeam
            if stage.has_combat2() && w.kind == WeaponType::Beam => {}
        g => return bad(&format!("guidance {:?} (only unguided, guided, turret, rocket and quadrant guns and freefall bombs are ported)", g)),
    }
    if w.cant_fire_while_ionized && !stage.has_combat2() {
        return bad("Seeker 0x0020 can't fire while ionized (combat2 stage only)");
    }
    if w.has_submunitions && !stage.has_combat() { return bad("submunitions (combat stages only)"); }
    if w.submunitions.iter().any(|s| s.fire_at_nearest) && !stage.has_escorts() {
        return bad("Flags2 0x0010 submunitions fire toward the nearest valid target (escorts stage only)");
    }
    if w.detonate_when_shot_expires && !stage.has_combat() { return bad("detonate when shot expires (combat stages only)"); }
    if let AmmoType::Energy(_) = w.ammo {
        if !stage.has_ship() { return bad("energy (fuel) ammo (FuelComponent: ship stage only)"); }
    }
    if w.guidance == GuidanceKind::Guided && !stage.has_escorts()
        && (w.jam_vulnerabilities.iter().any(|&v| v > 0.0) || w.seeker != SeekerFlags::default()) {
        return bad("jam vulnerabilities / seeker flags (escorts stage only)");
    }
    if stage.has_combat() {
        if w.damage.ionization != 0.0 && !stage.has_combat2() {
            return bad("ionization damage (IonizationComponent: combat2 stage only)");
        }
        if w.damage.knockback < 0.0 && !stage.has_escorts() {
            return bad("negative knockback (a tractor: escorts stage only)");
        }
    } else if w.vulnerable_to_pd && (w.shield_recharge != 0.0 || w.armor_recharge != 0.0) {
        return bad("PD-vulnerable shot with shield/armor recharge (Shield/ArmorRecharge are not in the slice)");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::systems::npc::hit_facts_known;

    /// Of the room before it nothing is known once a load has begun, be it of tables or of a room, and refused or not.
    #[test]
    fn a_load_forgets_the_last_hits() {
        let game = std::sync::Arc::new(crate::tables::GameTables::default());
        for tables in [true, false] {
            hit_facts_known(Some(true));
            crate::fault::note(|| "of another room".into());
            let why = if tables { super::read_tables(&mut serde_json::json!({}), Some(Default::default())).err() } else {
                super::read_room(&mut serde_json::json!({}), game.clone(), false).err()
            };
            assert!(!why.expect("nothing is there").contains("another room"));
            assert!(!hit_facts_known(None), "the hits, tables: {tables}");
            assert_eq!(crate::fault::take(), None, "tables: {tables}");
        }
    }
}
