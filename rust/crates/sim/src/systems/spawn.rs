//! NPC spawning (wave 2, travel track): the `npc spawner` world entity and
//! NpcRespawnSystem (TS packages/nova/src/nova_plugin/spawn/
//! npc_spawn_plugin.ts), which tops the system's traffic up with düde
//! ships jumping in from hyperspace under the arrival brake
//! (travel/arrival_brake.ts).
//!
//! A spawned ship is built from a SPAWN TEMPLATE per (shïp, gövt, AI type),
//! made at load of every ship the room's tables name (`template`): the entity
//! insertNpc puts in the world (makeNpcShip + deriveEntityComponents). The
//! spawn inserts it with the drawn kinematics; on the next step the Provide
//! systems add the rest (`derive::provide_at`; they run before anything reads
//! it). crate::derive_check compares it with TypeScript's own.
//!
//! A respawn of a gövt that may use hypergates, in a system with a working
//! one, comes through the gate instead (npc_hypergate.ts): staged on the
//! spawner (`gateArrivals`) and brought out GATE_ARRIVAL_LEAD_MS later at
//! the gate, leaving at once (mode 'depart' on the emergence heading). One
//! of a gövt that prefers hypergates always does.
//!
//! A ship of a gövt that starts disabled is spawned a hulk, whatever spawns
//! it (insertNpc and spawnPers call applyStartsDisabled): its template has
//! full Shield and Armor and `DisabledComponent {repairAt: null, hulk: true}`.
//!
//! Refused (fail at load): before the ai2 stage gövts that start disabled or
//! prefer hypergates; in the travel and ship stages also fleets, përs entries,
//! spawn bits and AppearOn, a seeded room's entrant and immune-to-player düdes.
//! The encounters stage takes those (track C):
//!
//! - **Fleets**: `spawn_fleet`. In the escorts stage with their escorts, in
//!   formation; before it a flët whose escorts can number more than 0 is
//!   refused.
//! - **Përs**: `spawn_pers`, rolled before every traffic spawn.
//! - **Spawn bits** (spawn_bits.ts): the first pilot to enter latches those of
//!   its control bits the tables' tests read (`SpawnBits`), and `tables` is
//!   what they leave of the candidates (effectiveNpcSpawnEntries /
//!   effectivePersEntries). The bundle has the tests parsed
//!   (`encounters.spawn`: `readBits`, `tests`).
//! - **awaitingEntrant**: the spawner waits for a player (player stage:
//!   `populate_for_entrant`; before it, for ever).

use detmath as m;
use crate::flags::Flags;
use serde_json::Value;

use crate::components::{Components, Disabled, Kind, MovementState, Npc, ShipParts, Stat, TurnTo};
use crate::data::Data;
use crate::groups::{TravelState, WorldEntityState};
use crate::math::{Angle, Position};
use crate::systems::formation::{join_fleet, FleetLayout};
use crate::systems::{derive, npc};
use crate::world::{IdKind, Uuid, World};

/// How many staged gate arrivals the spawner holds at most (more fails
/// loudly).
pub const MAX_GATE_ARRIVALS: usize = 8;

/// TS `NpcGateArrival`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GateArrival {
    /// The gate entity.
    pub gate: Uuid,
    pub emerge_at: f64,
    pub heading: f64,
    /// `SpawnData::templates` index (the arrival's `ship`).
    pub template: u16,
    /// `SpawnData::entries` index (the arrival's `dude`).
    pub entry: u16,
}

impl Default for GateArrival {
    fn default() -> Self {
        GateArrival { gate: Uuid::Genesis(0), emerge_at: 0.0, heading: 0.0, template: 0, entry: 0 }
    }
}

/// TS `NpcSpawnerComponent` ('NpcSpawner'): the fields that change. The
/// entries live in `SpawnData` (static).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Spawner {
    pub target_count: f64,
    pub next_spawn: f64,
    /// `gateArrivals[..n_gate]` (absent when 0).
    pub n_gate: u8,
    pub gate_arrivals: [GateArrival; MAX_GATE_ARRIVALS],
    /// `avgShips`, `awaitingEntrant`, `spawnBits`: they change with an
    /// entrant and a roomSeed only.
    pub avg_ships: Option<f64>,
    pub awaiting_entrant: bool,
    pub bits: SpawnBits,
}

/// TS `NpcSpawner.spawnBits`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum SpawnBits {
    #[default]
    Absent,
    /// `SpawnData::spawn_bits_json`.
    Genesis,
    /// An entrant's: `SpawnTests::read` indices (a set).
    Latched(u64),
}

impl SpawnBits {
    fn set(self, sd: &SpawnData) -> u64 {
        match self {
            SpawnBits::Absent => 0,
            SpawnBits::Genesis => sd.tests.genesis,
            SpawnBits::Latched(bits) => bits,
        }
    }
}

/// ncb.ts `NCBTestExpression`, what does not depend on the bits (spawn_bits.ts
/// `spawnContext`: no outfits, nothing explored, male, registered) worked out.
#[derive(Clone, Debug, PartialEq)]
pub enum SpawnTest {
    Const(bool),
    /// `SpawnTests::read` index.
    Bit(u8),
    Not(Box<SpawnTest>),
    And(Vec<SpawnTest>),
    Or(Vec<SpawnTest>),
    Count(Vec<SpawnTest>),
    Compare(char, Box<SpawnTest>, f64),
}

impl SpawnTest {
    fn parse(v: &Value, read: &[u32]) -> Result<SpawnTest, String> {
        let all = || v["operands"].as_array().ok_or("a spawn test's operands")?.iter()
            .map(|x| SpawnTest::parse(x, read)).collect::<Result<Vec<_>, String>>();
        Ok(match v["type"].as_str() {
            Some("true" | "gender" | "registered") => SpawnTest::Const(true),
            Some("outfit" | "explored") => SpawnTest::Const(false),
            Some("bit") => SpawnTest::Bit(read.iter().position(|b| v["bit"].as_u64() == Some(*b as u64))
                .ok_or("a spawn test's bit is not among readBits")? as u8),
            Some("not") => SpawnTest::Not(Box::new(SpawnTest::parse(&v["operand"], read)?)),
            Some("and") => SpawnTest::And(all()?),
            Some("or") => SpawnTest::Or(all()?),
            Some("count") => SpawnTest::Count(all()?),
            Some("compare") => SpawnTest::Compare(v["operator"].as_str().and_then(|o| o.chars().next()).ok_or("operator")?,
                Box::new(SpawnTest::parse(&v["count"], read)?), v["value"].as_f64().ok_or("a comparison's value")?),
            _ => return Err(format!("a spawn test of type {}", v["type"])),
        })
    }
    /// `evaluateParsedNCBTest`.
    fn passes(&self, bits: u64) -> bool {
        match self {
            SpawnTest::Const(x) => *x,
            SpawnTest::Bit(b) => bits >> b & 1 == 1,
            SpawnTest::Not(x) => !x.passes(bits),
            SpawnTest::And(l) => l.iter().all(|x| x.passes(bits)),
            SpawnTest::Or(l) => l.iter().any(|x| x.passes(bits)),
            SpawnTest::Count(_) => self.count(bits) > 0.0,
            SpawnTest::Compare(op, x, value) => match op {
                '=' => x.count(bits) == *value,
                '<' => x.count(bits) < *value,
                _ => x.count(bits) > *value,
            },
        }
    }
    /// `countNCBTest`.
    fn count(&self, bits: u64) -> f64 {
        match self {
            SpawnTest::Count(l) => l.iter().filter(|x| x.passes(bits)).count() as f64,
            x => x.passes(bits) as u8 as f64,
        }
    }
}

/// What gates the tables (spawn_bits.ts).
#[derive(Clone, Debug, Default)]
pub struct SpawnTests {
    /// `spawnTableBits`: the control bits the tests read, sorted.
    pub read: Vec<u32>,
    /// `spawnBits` at genesis, of `read`.
    genesis: u64,
    /// `npcTableIsGated`. (The përs table reads the same gated or not.)
    npcs: bool,
}

/// `effectiveNpcSpawnEntries` and `effectivePersEntries` under some bits, as
/// (`SpawnData::entries` index, weight) and (`SpawnData::pers` index, chance).
#[derive(Clone, Debug, Default)]
struct Tables {
    entries: Vec<(usize, f64)>,
    pers: Vec<(usize, f64)>,
}

impl SpawnData {
    fn tables(&self, bits: SpawnBits) -> Tables {
        let bits = bits.set(self);
        let passes = |t: &Option<SpawnTest>| t.as_ref().is_none_or(|t| t.passes(bits));
        let roaming = self.entries.iter().filter(|e| e.roaming_share && passes(&e.appear_on)).count() as f64;
        let entries = self.entries.iter().enumerate().filter(|(_, e)| !self.tests.npcs
            || passes(&e.appear_on) && (e.fleet.is_some() || e.ships.iter().any(|s| passes(&s.2))))
            .map(|(k, e)| (k, if self.tests.npcs && e.fleet.is_some() && e.roaming_share { e.weight / roaming } else { e.weight }))
            .collect();
        let active: Vec<usize> = (0..self.pers.len()).filter(|&k| passes(&self.pers[k].active_on)).collect();
        let n = active.len() as f64;
        let pers = active.into_iter().map(|k| (k, if self.pers[k].even_share { 100.0 / n } else { self.pers[k].chance })).collect();
        Tables { entries, pers }
    }
}

/// npc_hypergate.ts `GateUse`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum GateUse {
    Never,
    #[default]
    May,
    Prefer,
}

/// One NpcSpawnEntry: a düde, or a flët (`fleet`).
#[derive(Debug, Clone, Default)]
pub struct SpawnEntry {
    pub weight: f64,
    /// markDudeBooty's flags: düde booty & DUDE_BOOTY_MASK.
    pub booty_flags: f64,
    /// The düde's raw booty, aiType and gövt (a staged gate arrival's
    /// `dude`, hashed).
    pub booty: f64,
    pub ai_type: f64,
    pub govt: Option<String>,
    /// npc_hypergate.ts gateUse of the gövt.
    pub gate_use: GateUse,
    /// (template index, weight, `appearOn`) per düde ship, in the entry's order.
    pub ships: Vec<(usize, f64, Option<SpawnTest>)>,
    pub appear_on: Option<SpawnTest>,
    pub roaming_share: bool,
    /// düde Flags 0x0100 (markImmuneToPlayer; encounters stage).
    pub immune_to_player: bool,
    /// The entry's flët (encounters stage); `ships` is then empty.
    pub fleet: Option<FleetEntry>,
}

impl SpawnEntry {
    /// Whether a gate arrival drawn from it has this `dude` (written as `spawnNpc` writes it: what is not set is not there).
    fn stages(&self, dude: &Value) -> bool {
        let booty = (self.booty != 0.0 && !self.booty.is_nan()).then_some(self.booty);
        dude["aiType"].as_f64() == Some(self.ai_type) && dude["govt"].as_str() == self.govt.as_deref()
            && dude.get("immuneToPlayer").map(|v| v == true) == self.immune_to_player.then_some(true)
            && dude.get("booty").map(Value::as_f64) == booty.map(Some)
    }
}

/// A FleetSpawn.
#[derive(Debug, Clone)]
pub struct FleetEntry {
    /// `SpawnData::templates` index of the lead ship.
    pub lead: usize,
    /// Its escort groups, in order.
    pub escorts: Vec<EscortGroup>,
    /// The FleetSpawn as TS holds it (a staged gate arrival hashes it).
    pub json: Value,
}

impl FleetEntry {
    /// Whether some escort can come with the lead.
    pub fn can_have_escorts(&self) -> bool {
        self.escorts.iter().any(|e| detmath::js_max(e.min, e.max) > 0.0)
    }
}

/// One of a flët's escort groups: `min..=max` ships of one shïp.
#[derive(Debug, Clone)]
pub struct EscortGroup {
    pub min: f64,
    pub max: f64,
    /// `SpawnData::templates` index (escorts stage only).
    pub template: Option<usize>,
}

/// A PersSpawnEntry.
#[derive(Debug, Clone)]
pub struct PersEntry {
    pub chance: f64,
    pub active_on: Option<SpawnTest>,
    /// `evenShare`, `listed`.
    pub even_share: bool,
    pub listed: bool,
    /// None: it has no chance to come.
    pub template: Option<usize>,
    /// `EncounterData::pers` index.
    pub pers: u16,
    /// mïsn 'rescue' goal: held in the system ('shipOffer').
    pub holds_for_offer: bool,
}

/// A spawned ship's components (see the module doc).
#[derive(Debug)]
pub struct SpawnTemplate {
    pub derived: Components,
    pub derived_parts: ShipParts,
    /// The lists of its parts that are not inline.
    pub spill: crate::spill::Spill,
    /// ShipData.physics.speed (the gate emergence speed's base).
    pub ship_speed: f64,
    /// The derived entity's outfit capabilities (ship track).
    pub status: crate::systems::ship::GenesisStatus,
    /// Its gövt starts disabled (applyStartsDisabled made it a hulk).
    pub hulk: bool,
    pub who: Who,
}

/// The spawner's static data (`TravelData::spawn`).
#[derive(Debug)]
pub struct SpawnData {
    pub entries: Vec<SpawnEntry>,
    pub templates: Vec<SpawnTemplate>,
    /// The NpcSpawner's `entries` and `persEntries` exactly as the TS
    /// holds them (hashed generically: crate::digest).
    pub entries_json: Value,
    pub pers_json: Option<Value>,
    /// The përs entries, in order (encounters stage).
    pub pers: Vec<PersEntry>,
    /// NpcSpawner `spawnBits` at genesis.
    pub spawn_bits_json: Option<Value>,
    pub tests: SpawnTests,
    pub npc_kind: IdKind,
}

const NPC_RESPAWN_MIN_MS: f64 = 4000.0;
const NPC_RESPAWN_MAX_MS: f64 = 10000.0;
const NPC_RESPAWN_NONE_PENDING: f64 = -1.0;
/// arrival_brake.ts.
const HYPERSPACE_ARRIVAL_DISTANCE_MIN: f64 = 1800.0;
const HYPERSPACE_ARRIVAL_DISTANCE_MAX: f64 = 2300.0;
const HYPERSPACE_ARRIVAL_SPEED: f64 = 1450.0;
/// npc_spawn_plugin.ts.
const PERS_SPAWN_CHANCE: f64 = 0.05;

// ------------------------------------------------------------ loading

fn refuse(what: &str) -> String {
    format!("unsupported: {} (not ported)", what)
}

/// One of the `gateArrivals` that a spawner holds in mid-play. It was drawn from the entries, and says all of its own that it
/// needs: any entry that says the same of its düde, and has this shïp, brings out the same ship (and so does any equal flët).
fn parse_gate_arrival(a: &Value, entries: &[SpawnEntry], templates: &[SpawnTemplate], data: &mut Data) -> Result<GateArrival, String> {
    let ship = a["ship"].as_str().ok_or("ship")?;
    let is_it = |t: usize| templates[t].derived.ship.is_some_and(|s| data.ship_ids[s as usize] == ship);
    let (dude, fleet) = (a.get("dude"), a.get("fleet"));
    let drawn = |e: &SpawnEntry| match (&e.fleet, dude, fleet) {
        (Some(f), None, Some(of)) => (f.json == *of && is_it(f.lead)).then_some(f.lead),
        (None, Some(d), None) if e.stages(d) => e.ships.iter().map(|s| s.0).find(|&t| is_it(t)),
        _ => None,
    };
    let (entry, template) = entries.iter().enumerate().find_map(|(k, e)| Some((k, drawn(e)?)))
        .ok_or_else(|| format!("{a}, which none of the spawner's entries brings"))?;
    let number = |k: &str| a[k].as_f64().ok_or_else(|| format!("{k} {}", a[k]));
    let (emerge_at, heading) = (number("emergeAt")?, number("heading")?);
    let gate = data.intern(a["gate"].as_str().ok_or("gate")?);
    Ok(GateArrival { gate, emerge_at, heading, template: template as u16, entry: entry as u16 })
}

/// Parses an NpcSpawner value and makes the templates of the ships it names.
pub fn parse_spawner(v: &Value, b: &Value, uuid: &str, data: &mut Data) -> Result<Spawner, String> {
    if uuid != "npc spawner" {
        return Err(format!("an NpcSpawner on {} (only 'npc spawner' has one)", uuid));
    }
    // combat2 refuses it (spawned ships would need the combat-remainder
    // components); the ship stage takes them from the templates.
    if data.stage != crate::data::Stage::Travel && !data.stage.has_ship() { // ship-track hook
        return Err(format!("unsupported in the {} stage: an npc spawner", data.stage.name()));
    }
    let enc = data.stage.has_encounters();
    let o = v.as_object().ok_or("NpcSpawner")?;
    for k in o.keys() {
        match k.as_str() {
            "targetCount" | "entries" | "nextSpawn" => {}
            "persEntries" if v[k].as_array().is_some_and(|a| a.is_empty()) => {}
            "persEntries" | "avgShips" | "spawnBits" | "awaitingEntrant" | "gateArrivals" if enc => {}
            other => return Err(refuse(&format!("NpcSpawner.{}", other))),
        }
    }
    let mut templates = Vec::new();
    let mut entries = Vec::new();
    // (`tests`: every expression the tables have, as `classifySpawnTest` has it.)
    let gates = &b["encounters"]["spawn"];
    let mut tests = SpawnTests::default();
    for x in gates["readBits"].as_array().into_iter().flatten().filter(|_| enc) {
        tests.read.push(x.as_u64().and_then(|b| u32::try_from(b).ok()).ok_or("spawn.readBits")?);
    }
    if tests.read.len() > 64 {
        return Err(format!("unsupported: spawn tables that read {} control bits", tests.read.len()));
    }
    for b in v["spawnBits"].as_array().into_iter().flatten() {
        if let Some(k) = tests.read.iter().position(|r| b.as_u64() == Some(*r as u64)) {
            tests.genesis |= 1 << k;
        }
    }
    let read = tests.read.clone();
    let test = |x: Option<&Value>| -> Result<Option<SpawnTest>, String> {
        let Some(x) = x else { return Ok(None) };
        let t = &gates["tests"][x.as_str().ok_or("a spawn test")?];
        match t["kind"].as_str() {
            Some("constant") => Ok(Some(SpawnTest::Const(t["value"] == true))),
            Some("invalid") => Ok(Some(SpawnTest::Const(false))),
            Some("gated") => SpawnTest::parse(&t["expression"], &read).map(Some),
            _ => Err(format!("the bundle's spawn.tests lack {}", x)),
        }
    };
    for e in v["entries"].as_array().ok_or("NpcSpawner.entries")? {
        for k in e.as_object().ok_or("NpcSpawner entry")?.keys() {
            if k != "weight" && k != "dude" && !(enc && matches!(k.as_str(), "fleet" | "appearOn" | "roamingShare")) {
                return Err(refuse(&format!("an NpcSpawner entry with {}", k)));
            }
        }
        if let (true, None, Some(f)) = (enc, e.get("dude"), e.get("fleet")) {
            let fleet = parse_fleet("a flët's", f, &mut templates, data)?;
            if fleet.can_have_escorts() && !data.stage.has_escorts() {
                return Err(format!("unsupported in the {} stage: a spawn of flët {} with escorts (escorts stage only)",
                    data.stage.name(), f));
            }
            let gate_use = gate_use(data, f["govt"].as_str())?;
            entries.push(SpawnEntry { weight: e["weight"].as_f64().ok_or("entry weight")?, gate_use,
                fleet: Some(fleet), appear_on: test(e.get("appearOn"))?,
                roaming_share: e["roamingShare"].as_bool() == Some(true), ..Default::default() });
            continue;
        }
        let dude = e.get("dude").ok_or_else(|| refuse("a flët spawn entry"))?;
        let mut entry = SpawnEntry { weight: e["weight"].as_f64().ok_or("entry weight")?, appear_on: test(e.get("appearOn"))?,
            roaming_share: e["roamingShare"].as_bool() == Some(true), ..parse_dude("a düde's", dude, &mut templates, data)? };
        for (s, v) in entry.ships.iter_mut().zip(dude["ships"].as_array().into_iter().flatten()) {
            s.2 = test(v.get("appearOn"))?;
        }
        entries.push(entry);
    }
    tests.npcs = entries.iter().any(|e| e.appear_on.is_some() || e.roaming_share || e.ships.iter().any(|s| s.2.is_some()));
    let mut pers: Vec<PersEntry> = Vec::new();
    for p in v["persEntries"].as_array().into_iter().flatten() {
        let chance = p["chance"].as_f64().ok_or("përs chance")?;
        let even_share = p["evenShare"].as_bool() == Some(true);
        let comes = chance > 0.0 || even_share;
        let template = if comes {
            gate_use(data, p["govt"].as_str())?;
            Some(push_template("a përs'", p["ship"].as_str().ok_or("përs ship")?, p["govt"].as_str(),
                p["aiType"].as_f64().ok_or("përs aiType")?, &mut templates, data)?)
        } else {
            None
        };
        pers.push(PersEntry { chance, active_on: test(p.get("activeOn"))?, even_share,
            listed: p["listed"].as_bool() == Some(true), template,
            pers: if comes { crate::systems::encounters::pers_index(data, p)? } else { 0 },
            holds_for_offer: p["holdsForOffer"].as_bool() == Some(true) });
    }
    let staged = v["gateArrivals"].as_array().map_or(&[][..], Vec::as_slice);
    if staged.len() > MAX_GATE_ARRIVALS {
        return Err(format!("unsupported: gate arrivals staged: {}, at most {MAX_GATE_ARRIVALS}", staged.len()));
    }
    let mut gate_arrivals = [GateArrival::default(); MAX_GATE_ARRIVALS];
    for (at, a) in gate_arrivals.iter_mut().zip(staged) {
        *at = parse_gate_arrival(a, &entries, &templates, data).map_err(|why| format!("NpcSpawner.gateArrivals: {why}"))?;
    }
    let npc_kind = data.intern_kind("npc");
    data.travel.spawn = Some(SpawnData {
        entries,
        templates,
        entries_json: v["entries"].clone(),
        pers_json: v.get("persEntries").cloned(),
        pers,
        spawn_bits_json: v.get("spawnBits").cloned(),
        tests,
        npc_kind,
    });
    Ok(Spawner {
        target_count: v["targetCount"].as_f64().ok_or("NpcSpawner.targetCount")?,
        next_spawn: v["nextSpawn"].as_f64().ok_or("NpcSpawner.nextSpawn")?,
        avg_ships: v["avgShips"].as_f64(),
        awaiting_entrant: v["awaitingEntrant"].as_bool() == Some(true),
        bits: if v.get("spawnBits").is_some() { SpawnBits::Genesis } else { SpawnBits::Absent },
        n_gate: staged.len() as u8,
        gate_arrivals,
    })
}

/// A staged DudeSpawn (its `weight` is the entry's).
fn parse_dude(whose: &str, dude: &Value, templates: &mut Vec<SpawnTemplate>, data: &Data)
    -> Result<SpawnEntry, String> {
    for k in dude.as_object().ok_or("dude")?.keys() {
        if !matches!(k.as_str(), "aiType" | "govt" | "ships" | "booty") && !(data.stage.has_encounters() && k == "immuneToPlayer") {
            return Err(refuse(&format!("a düde entry with {}", k)));
        }
    }
    let ai = dude["aiType"].as_f64().ok_or("dude.aiType")?;
    let govt = dude["govt"].as_str();
    let gate_use = gate_use(data, govt)?;
    let mut ships = Vec::new();
    for s in dude["ships"].as_array().ok_or("dude.ships")? {
        if s.get("appearOn").is_some() && !data.stage.has_encounters() {
            return Err(refuse("a düde ship with AppearOn"));
        }
        let id = s["id"].as_str().ok_or("dude ship id")?;
        let t = push_template(whose, id, govt, ai, templates, data)?;
        ships.push((t, s["weight"].as_f64().ok_or("dude ship weight")?, None));
    }
    // (booty ?? 0) & DUDE_BOOTY_MASK (ToInt32, then the mask).
    let booty = dude["booty"].as_f64().unwrap_or(0.0);
    let booty_flags = f64::from(m::to_int32(booty) & 0x007f);
    Ok(SpawnEntry { weight: 0.0, booty_flags, booty,
        ai_type: ai, govt: govt.map(|g| g.to_string()), gate_use, ships,
        immune_to_player: dude["immuneToPlayer"].as_bool() == Some(true), ..Default::default() })
}

/// npc_hypergate.ts `gateUse` of a gövt (0x0020 wins over 0x0040). Before the
/// ai2 stage, whose AI they need, 'prefer' and starts-disabled gövts are refused.
fn gate_use(data: &Data, govt: Option<&str>) -> Result<GateUse, String> {
    let Some(g) = govt else { return Ok(GateUse::May) };
    let g = data.govts.iter().find(|x| x.id == g).ok_or_else(|| format!("a spawn of unknown gövt {}", g))?;
    let gate = if g.no_gates { GateUse::Never } else if g.prefers_gates { GateUse::Prefer } else { GateUse::May };
    if !data.stage.has_ai2() {
        if g.starts_disabled {
            return Err(refuse(&format!("a spawn of starts-disabled gövt {}", g.id)));
        }
        if gate == GateUse::Prefer {
            return Err(refuse(&format!("a spawn of prefers-hypergates gövt {}", g.id)));
        }
    }
    Ok(gate)
}

/// The template of what `whose` of the room's tables names, made of the data as `makeNpcShip` and `insertNpc` make it: its place in
/// `templates`, which has one of each. Err, by name: the data have no such shïp, or the engine cannot run what it brings with it. So every hull
/// that can come without an input is settled at load, for a step has only templates to spawn from.
fn push_template(whose: &str, id: &str, govt: Option<&str>, ai: f64, templates: &mut Vec<SpawnTemplate>, data: &Data)
    -> Result<usize, String> {
    let named = |why: String| format!("{} {}: {}", whose, id, why);
    let who = Who::of(id, govt, ai, data).map_err(named)?;
    if let Some(k) = templates.iter().position(|t| t.who == who) {
        return Ok(k);
    }
    let t = template(who, data).map_err(named)?;
    if data.stage.is_armed() {
        crate::scene::check_ship_weapons(data, &t.derived_parts, &t.spill).map_err(named)?;
    }
    templates.push(t);
    Ok(templates.len() - 1)
}

/// What a spawned ship is made of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Who {
    hull: u32,
    govt: Option<u16>,
    ai_type: i16,
}

impl Who {
    pub(crate) fn of(id: &str, govt: Option<&str>, ai: f64, data: &Data) -> Result<Who, String> {
        let hull = crate::scene::ship_index(data, id)? as u32;
        let known = |g: &str| data.govts.iter().position(|x| x.id == g).map(|g| g as u16).ok_or_else(|| format!("gövt {} is not in the data", g));
        let ai_type = if ai > 0.0 { npc::whole_ai_type(ai).ok_or_else(|| format!("unsupported: AI type {ai}"))? } else { data.escort_types[hull as usize].inherent_ai };
        Ok(Who { hull, govt: govt.map(known).transpose()?, ai_type })
    }
}

/// npc_spawn_plugin.ts `makeNpcShip`, derived, and `applyStartsDisabled`.
pub(crate) fn template(who: Who, data: &Data) -> Result<SpawnTemplate, String> {
    let Who { hull, govt, ai_type } = who;
    let id = &data.ship_ids[hull as usize];
    let ship = &data.game_data["Ship"][id];
    let derive::Stocked { mut components, mut parts, spill, status } = derive::stocked(hull, data);
    let sp = parts.ship_physics.expect("derived");
    npc::check_ported(data, id, ai_type, &ship["aiFlags"], sp.inertialess(), status.can_cloak())?;
    if let Some(g) = govt {
        npc::validate_govt(data, g)?;
    }
    components.govt = govt;
    parts.npc = Some(Npc::new(ai_type));
    // makeHulk: full stats, which the providers leave, and nothing provides a DisabledComponent.
    let hulk = govt.is_some_and(|g| data.govts[g as usize].starts_disabled);
    if hulk {
        components.armor = Some(Stat { current: sp.armor(), max: sp.armor(), min: 0.0, recharge: sp.armor_recharge() });
        components.shield = Some(Stat { current: sp.shield(), max: sp.shield(), min: crate::systems::ship::shield_floor(sp.shield()), recharge: sp.shield_recharge() });
        components.disabled = Some(Disabled::new(None));
    }
    let ship_speed = ship["physics"]["speed"].as_f64().ok_or("ShipData.physics.speed")?;
    Ok(SpawnTemplate { derived: components, derived_parts: parts, spill, ship_speed, status, hulk, who })
}

/// Parses a FleetSpawn; its lead flies with AI type 0 (the hull's own).
/// Escorts of a flët, all groups together (an empty group counts as one). Each
/// is an entity while the ship cap lets it in, and a uuid even when not.
const MAX_FLEET_ESCORTS: f64 = 1024.0;

fn parse_fleet(whose: &str, f: &Value, templates: &mut Vec<SpawnTemplate>, data: &Data)
    -> Result<FleetEntry, String> {
    let lead = push_template(&format!("{whose} lead"), f["leadShip"].as_str().ok_or("flët leadShip")?, f["govt"].as_str(), 0.0,
        templates, data)?;
    let mut escorts = Vec::new();
    let mut most = 0.0;
    for e in f["escorts"].as_array().ok_or("flët escorts")? {
        let (min, max) = (e["min"].as_f64().ok_or("escort min")?, e["max"].as_f64().ok_or("escort max")?);
        if !(min >= 0.0 && min.fract() == 0.0 && max >= 0.0 && max.fract() == 0.0) {
            return Err(format!("unsupported: flët escort counts {}..{} (not whole numbers from 0)", min, max));
        }
        most = crate::intake::count(most + min.max(max).max(1.0), MAX_FLEET_ESCORTS, "escorts of a flët")?;
        let template = if data.stage.has_escorts() {
            Some(push_template(&format!("{whose} escort"), e["id"].as_str().ok_or("escort id")?, f["govt"].as_str(), 0.0, templates, data)?)
        } else {
            None
        };
        escorts.push(EscortGroup { min, max, template });
    }
    Ok(FleetEntry { lead, escorts, json: f.clone() })
}

/// Loads the system's reinforcement flët (its lead's template joins the
/// spawner's; without a spawner this makes the
/// SpawnData). Before the escorts stage escorts load and `spawn_fleet`
/// refuses them (a system can name a flët that is never called).
pub(crate) fn load_reinforcement_fleet(f: &Value, data: &mut Data) -> Result<FleetEntry, String> {
    gate_use(data, f["govt"].as_str())?;
    with_templates(data, |templates, data| parse_fleet("a reinforcement flët's", f, templates, data))
}

/// A staged defence fleet's düde (player track; `load_reinforcement_fleet`'s
/// twin).
pub(crate) fn load_defense_dude(dude: &Value, data: &mut Data) -> Result<SpawnEntry, String> {
    with_templates(data, |templates, data| parse_dude("a defence fleet's", dude, templates, data))
}

/// Runs `parse` on the spawner's templates (made if it has none).
fn with_templates<T>(data: &mut Data,
    parse: impl FnOnce(&mut Vec<SpawnTemplate>, &Data) -> Result<T, String>) -> Result<T, String> {
    let mut templates = data.travel.spawn.as_mut().map(|s| std::mem::take(&mut s.templates)).unwrap_or_default();
    let parsed = parse(&mut templates, data)?;
    match data.travel.spawn.as_mut() {
        Some(s) => s.templates = templates,
        None => {
            let npc_kind = data.intern_kind("npc");
            data.travel.spawn = Some(SpawnData {
                entries: Vec::new(), templates, entries_json: Value::Null, pers_json: None, pers: Vec::new(),
                spawn_bits_json: None, tests: SpawnTests::default(), npc_kind,
            });
        }
    }
    Ok(parsed)
}

/// Parses one TS entity's components (a spawn template of the harness, for
/// crate::derive_check) like a genesis ship's. `stepped`: after its first step.
pub(crate) fn parse_entity(comps: &Value, name: &str, stepped: bool, data: &mut Data)
    -> Result<(Components, ShipParts, crate::systems::ship::GenesisStatus), String> {
    let mut c = Components::new(Kind::Ship);
    let id = comps["Ship"]["id"].as_str().ok_or("template Ship.id")?;
    c.ship = Some(crate::scene::ship_index(data, id)? as u32);
    if let Some(v) = comps.get("MovementState") {
        c.movement = Some(crate::scene::parse_movement_state(v)?);
    }
    if let Some(v) = comps.get("MovementPhysics") {
        c.physics = Some(crate::scene::parse_movement_physics(v)?);
    }
    let mut parts = ShipParts::EMPTY;
    crate::intake::check_owned(comps)?;
    crate::scene::parse_combat_components(comps, name, &mut c, &mut parts, data)?;
    crate::systems::npc::parse_genesis(comps, name, &mut c, &mut parts, data)?;
    if let Some(g) = c.govt {
        crate::systems::npc::validate_govt(data, g)?;
    }
    let refused: Vec<&str> = if data.stage.has_escorts() { // escorts-track hook
        crate::systems::escorts::UNSUPPORTED_GENESIS_ESCORTS.iter().chain(&["FormationComponent", "EscortCommand", "FiringGroup"]).copied().collect()
    } else if data.stage.has_ship() { // ship-track hook
        crate::systems::ship::UNSUPPORTED_GENESIS_SHIP.to_vec()
    } else {
        crate::systems::npc::UNSUPPORTED_GENESIS_AI.iter().chain(super::travel::UNSUPPORTED_GENESIS_TRAVEL).copied().collect()
    };
    for n in refused {
        // (player-track hook: player::fold_systems provides a spawned ship's.)
        if comps.get(n).is_some() && !(n == "FoldState" && data.stage.has_player()) {
            return Err(format!("unsupported in the travel stage: spawn template {} has {}", name, n));
        }
    }
    let status = crate::systems::ship::parse_genesis(comps, name, &mut c, &mut parts, data)?; // ship-track hook
    crate::known::check_template(&c, &parts, &status.status(), data, comps, &format!("spawn template {}", name), stepped)?;
    Ok((c, parts, status))
}

// ------------------------------------------------------------ NpcRespawnSystem

/// TS `NpcRespawnSystem` (populateForEntrant, or respawnTraffic and
/// emergeGateArrivals).
pub fn npc_respawn_system(w: &mut World, data: &Data) {
    // Only an entity with an NpcSpawner acts (WorldEntityState; free slots
    // are EMPTY): without one, skip the scan for it.
    if !w.world_entity.slots().iter().any(|g| g.npc_spawner.is_some()) {
        return;
    }
    let now = w.time.time;
    for k in 0..w.kinds.rest.len() {
        let si = w.kinds.rest[k] as usize;
        let c = &w.entities[si].c;
        if c.kind != Kind::World {
            continue;
        }
        let Some(mut sp) = w.group::<WorldEntityState>(c).and_then(|g| g.npc_spawner) else { continue };
        let entrant = w.player.live() > 0; // player track
        if sp.awaiting_entrant {
            if entrant {
                populate_for_entrant(w, data, &mut sp, now);
                w.group_mut::<WorldEntityState>(si).unwrap().npc_spawner = Some(sp);
            }
            continue;
        }
        if entrant {
            latch_spawn_bits(w, data, &mut sp);
        }
        // trafficCount(LiveNpcsQuery): every NpcComponent (ships only, enforced
        // by World::insert) but reinforcements, defenders, or a player's flock.
        let live = w.kinds.ships.iter().map(|&i| &w.entities[i as usize]).filter(|e| e.c.kind != Kind::Removed
            && w.parts(&e.c).is_some_and(|p| p.npc.is_some())
            && !crate::systems::encounters::not_traffic(w, &e.c)
            && crate::systems::player::flock_player(w, e.uuid).is_none()).count() as f64;
        let staged = sp.n_gate as f64;
        if live + staged >= sp.target_count {
            if sp.next_spawn != NPC_RESPAWN_NONE_PENDING {
                sp.next_spawn = NPC_RESPAWN_NONE_PENDING;
            }
        } else if sp.next_spawn < 0.0 {
            sp.next_spawn = now + (NPC_RESPAWN_MIN_MS + w.rng.next() * (NPC_RESPAWN_MAX_MS - NPC_RESPAWN_MIN_MS));
        } else if now >= sp.next_spawn {
            sp.next_spawn = NPC_RESPAWN_NONE_PENDING;
            // `pending` is a copy of the staged list; spawnNpc may append
            // to it, and it replaces the list only if it grew.
            spawn_npc(w, data, &mut sp, now, true);
        }
        emerge_gate_arrivals(w, data, &mut sp, now);
        w.group_mut::<WorldEntityState>(si).unwrap().npc_spawner = Some(sp);
    }
}

/// npc_spawn_plugin.ts `pickWeighted` (one draw, none for a zero total).
fn pick_weighted<T>(w: &mut World, items: &[T], weight: impl Fn(&T) -> f64) -> Option<usize> {
    let total = items.iter().fold(0.0, |s, x| s + detmath::js_max(0.0, weight(x)));
    if total <= 0.0 {
        return None;
    }
    let mut roll = w.rng.next() * total;
    for (k, x) in items.iter().enumerate() {
        roll -= detmath::js_max(0.0, weight(x));
        if roll < 0.0 {
            return Some(k);
        }
    }
    Some(items.len() - 1)
}

// npc_hypergate.ts / npc_spawn_plugin.ts gate constants.
const MAY_GATE_ARRIVAL_CHANCE: f64 = 0.5;
const GATE_EMERGENCE_SPEED_FACTOR: f64 = 2.0;
const GATE_ARRIVAL_LEAD_MS: f64 = 2000.0;
const GATE_SILHOUETTE_MS: f64 = 350.0;
const GATE_ARRIVAL_SPACING_MS: f64 = 1500.0;

/// npc_spawn_plugin.ts `gateArrivalState`: the gate (uuid) and emergence
/// heading of a respawn of `entry`'s gövt, or None for a jump-in.
fn gate_arrival_state(w: &mut World, data: &Data, entry: &SpawnEntry) -> Option<(Uuid, Angle)> {
    if entry.gate_use == GateUse::Never {
        return None;
    }
    // Working hypergates with a MovementState, sorted by uuid.
    let mut gates: Vec<(Uuid, u16)> = Vec::new();
    for e in &w.entities {
        let Some(g) = w.group::<WorldEntityState>(&e.c) else { continue };
        let Some(pd) = g.planet_data else { continue };
        if data.travel.planets[pd as usize].working_gate && e.c.movement.is_some() {
            gates.push((e.uuid, pd));
        }
    }
    if gates.is_empty() {
        return None;
    }
    if entry.gate_use == GateUse::May && w.rng.next() >= MAY_GATE_ARRIVAL_CHANCE {
        return None;
    }
    gates.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    let k = if gates.len() == 1 { 0 } else { w.rng.below(gates.len() as f64) as usize };
    let (uuid, pd) = gates.swap_remove(k);
    let heading = match data.travel.planets[pd as usize].emergence_angle {
        Some(a) => Angle::new(a * detmath::PI / 180.0),
        None => Angle::new(w.rng.next() * 2.0 * detmath::PI),
    };
    Some((uuid, heading))
}

/// npc_spawn_plugin.ts `gateEmergeTime`.
fn gate_emerge_time(sp: &Spawner, gate: Uuid, now: f64) -> f64 {
    let mut last: Option<f64> = None;
    for a in &sp.gate_arrivals[..sp.n_gate as usize] {
        if a.gate == gate {
            last = Some(detmath::js_max(last.unwrap_or(f64::NEG_INFINITY), a.emerge_at));
        }
    }
    match last {
        None => now + GATE_ARRIVAL_LEAD_MS,
        Some(l) => detmath::js_max(now + GATE_SILHOUETTE_MS, l + GATE_ARRIVAL_SPACING_MS),
    }
}

/// ship_cap.ts `shipSlotFree` for traffic (LiveShips: every Ship; the
/// "others" are all but the players' ships).
fn ship_slot_free(w: &World) -> bool {
    let ships = w.entities.iter().filter(|e| e.c.kind != Kind::Removed && e.c.ship.is_some()).count();
    ships < w.in_force.limits.ships_total && ships - w.player.live() < w.in_force.limits.ships_others // player track
}

/// A ship built from template `t` put in the world as `uuid` (insertNpc
/// after its cap check). `depart_heading`: leaveFromGate.
fn insert_template(w: &mut World, t: &SpawnTemplate, uuid: Uuid, ms: MovementState,
    depart_heading: Option<f64>) -> usize {
    let mut c = t.derived;
    c.movement = Some(ms);
    let i = w.insert_parts_of(uuid, c, &t.derived_parts, &t.spill);
    if let Some(h) = depart_heading {
        let npc = w.group_mut::<ShipParts>(i).and_then(|p| p.npc.as_mut()).expect("a spawned NPC");
        npc.mode = Some(crate::components::NpcMode::Depart);
        npc.depart_heading = Some(h);
    }
    crate::systems::ship::insert_status(w, i, t.status); // ship-track hook
    if t.hulk {
        w.group_or_insert::<crate::groups::NpcExtra>(i).hulk = Some(true); // its DisabledComponent's
    }
    i
}

/// Inserts a düde ship built from template `t` of `entry`: None when the
/// ship cap refuses it.
fn insert_spawned(w: &mut World, sd: &SpawnData, t: &SpawnTemplate, ms: MovementState, entry: &SpawnEntry,
    depart_heading: Option<f64>) -> Option<usize> {
    // insert(ids.next('npc'), ship): the id is drawn before insertNpc's
    // cap check.
    let uuid = w.mint(sd.npc_kind);
    ship_slot_free(w).then(|| insert_dude(w, t, uuid, ms, entry, depart_heading))
}

fn insert_dude(w: &mut World, t: &SpawnTemplate, uuid: Uuid, ms: MovementState, entry: &SpawnEntry,
    depart_heading: Option<f64>) -> usize {
    let i = insert_template(w, t, uuid, ms, depart_heading);
    let g = w.group_or_insert::<TravelState>(i);
    g.booty_flags = Some(entry.booty_flags);
    if entry.immune_to_player {
        g.immune_to_player = Some(true);
        w.flags.on(Flags::IMMUNE);
    }
    i
}

// ---- player track
/// defense_fleet_system.ts `launchDefender`: one ship of the düde off the
/// stellar at `at`, on a random heading. None: the ship cap ('defender':
/// the total alone) refuses it.
pub(crate) fn launch_defender(w: &mut World, data: &Data, dude: &SpawnEntry, at: Position) -> Option<usize> {
    let sd = data.travel.spawn.as_ref().expect("a defence fleet's spawn data");
    let k = pick_weighted(w, &dude.ships, |s| s.1)?;
    let t = &sd.templates[dude.ships[k].0];
    let bearing = Angle::new(w.rng.next() * 2.0 * detmath::PI);
    let ms = placed(at, bearing.unit_vector().scale(t.ship_speed / 2.0), bearing);
    let uuid = w.mint(sd.npc_kind);
    let ships = w.entities.iter().filter(|e| e.c.kind != Kind::Removed && e.c.ship.is_some()).count();
    (ships < w.in_force.limits.ships_total).then(|| insert_dude(w, t, uuid, ms, dude, None))
}

/// npc_spawn_plugin.ts `spawnFleet`: the lead, then its escorts sitting in
/// their formation slots on it, all in the lead's firing group. Every escort
/// count is drawn first. Returns what was inserted, the lead first (nothing
/// when the ship cap refuses the lead).
pub(crate) fn spawn_fleet(w: &mut World, data: &Data, fleet: &FleetEntry, ms: MovementState,
    depart_heading: Option<f64>) -> Vec<usize> {
    let sd = data.travel.spawn.as_ref().expect("a flët's spawn data");
    let leader = w.mint(sd.npc_kind);
    if !ship_slot_free(w) {
        return Vec::new();
    }
    let lead = &sd.templates[fleet.lead];
    let i = insert_template(w, lead, leader, ms, depart_heading);
    w.entities[i].c.firing_group = Some(leader);
    let mut spawned = vec![i];
    // (template, shïp, count) per escort group.
    let groups: Vec<(usize, u32, usize)> = fleet.escorts.iter().map(|e| {
        let count = e.min + w.rng.below(detmath::js_max(1.0, e.max - e.min + 1.0));
        if count > 0.0 && e.template.is_none() {
            crate::fault::note(|| format!("unsupported in the {} stage: flët {} arrives with escorts (escorts stage only)",
                data.stage.name(), fleet.json));
        }
        let t = e.template.unwrap_or(fleet.lead);
        (t, sd.templates[t].derived.ship.expect("a template's shïp"), if e.template.is_some() { count as usize } else { 0 })
    }).collect();
    if groups.iter().all(|g| g.2 == 0) {
        return spawned;
    }
    let sizes: Vec<(u32, usize)> = groups.iter().map(|g| (g.1, g.2)).collect();
    let layout = FleetLayout::new(data, lead.derived.ship.expect("a template's shïp"), &sizes);
    let mut slot = 0;
    for &(t, _, count) in &groups {
        for _ in 0..count {
            let at = layout.station(ms.position, ms.rotation, slot);
            // insert(ids.next('npc'), escort): minted before the cap check.
            let uuid = w.mint(sd.npc_kind);
            if ship_slot_free(w) {
                let e = insert_template(w, &sd.templates[t], uuid, placed(at, ms.velocity, ms.rotation), None);
                join_fleet(w, e, leader, slot);
                spawned.push(e);
            }
            slot += 1;
        }
    }
    spawned
}

/// npc_spawn_plugin.ts `maybeSpawnPers`: pickPersEntry draws once even for
/// an empty list. Returns how many came, like the spawners below.
fn maybe_spawn_pers(w: &mut World, sd: &SpawnData, pers: &[(usize, f64)], at_edge: bool) -> usize {
    let roll = w.rng.next();
    let total = pers.iter().fold(0.0, |s, p| s + detmath::js_max(0.0, p.1));
    if total <= 0.0 {
        return 0;
    }
    let scale = PERS_SPAWN_CHANCE / detmath::js_max(100.0, total);
    let mut remaining = roll;
    for p in pers {
        let width = detmath::js_max(0.0, p.1) * scale;
        if remaining < width {
            return spawn_pers(w, sd, &sd.pers[p.0], at_edge);
        }
        remaining -= width;
    }
    0
}

/// npc_spawn_plugin.ts `spawnPers`.
fn spawn_pers(w: &mut World, sd: &SpawnData, p: &PersEntry, at_edge: bool) -> usize {
    // Nobody is in the system twice.
    if w.entities.iter().any(|e| e.c.kind != Kind::Removed
        && w.group::<TravelState>(&e.c).is_some_and(|t| t.pers.or(t.person.and_then(|p| p.twin)) == Some(p.pers))) {
        return 0;
    }
    let t = &sd.templates[p.template.expect("a përs that can come")];
    let ms = if at_edge { jump_in_state(w) } else { already_there_state(w, t) };
    // (Unlike a düde's, a përs's id is drawn after the cap check.)
    if !ship_slot_free(w) {
        return 0;
    }
    let uuid = w.mint(sd.npc_kind);
    let i = insert_template(w, t, uuid, ms, None);
    let g = w.group_or_insert::<TravelState>(i);
    g.pers = Some(p.pers);
    if p.holds_for_offer {
        w.group_or_insert::<crate::groups::NpcExtra>(i).system_hold = Some(crate::systems::ai2::HoldReason::ShipOffer);
    }
    if at_edge {
        begin_arrival_brake(w, i);
    }
    1
}

/// arrival_brake.ts `beginArrivalBrake`: no MovementPhysics yet (the
/// providers add it next step), so only the brake.
fn begin_arrival_brake(w: &mut World, i: usize) {
    w.group_or_insert::<TravelState>(i).arrival_brake = Some(super::travel::ArrivalBrake {
        from_speed: HYPERSPACE_ARRIVAL_SPEED,
        remaining_ms: super::travel::HYPERSPACE_ARRIVAL_BRAKE_MS,
    });
}

/// A still ship's MovementState at `position`.
pub(crate) fn placed(position: Position, velocity: crate::math::Vec2, rotation: Angle) -> MovementState {
    MovementState::new(position, velocity, rotation, 0.0, false, 0.0, TurnTo::Absent, None, None)
}

/// npc_spawn_plugin.ts `jumpInState`: two draws.
fn jump_in_state(w: &mut World) -> MovementState {
    let out = Angle::new(w.rng.next() * 2.0 * detmath::PI).unit_vector();
    let distance = HYPERSPACE_ARRIVAL_DISTANCE_MIN
        + w.rng.next() * (HYPERSPACE_ARRIVAL_DISTANCE_MAX - HYPERSPACE_ARRIVAL_DISTANCE_MIN);
    let inward = out.scale(-1.0);
    placed(Position::new(out.x * distance, out.y * distance), inward.scale(HYPERSPACE_ARRIVAL_SPEED), inward.angle())
}

// ---- player track: a room fills up as a pilot enters
/// npc_spawn_plugin.ts `alreadyThereState`: three draws.
fn already_there_state(w: &mut World, t: &SpawnTemplate) -> MovementState {
    const INITIAL_SPAWN_HALF_SIZE: f64 = 800.0;
    const DERELICT_SPAWN_HALF_SIZE: f64 = 2000.0;
    let half_size = if t.hulk { DERELICT_SPAWN_HALF_SIZE } else { INITIAL_SPAWN_HALF_SIZE };
    let x = (w.rng.next() * 2.0 - 1.0) * half_size;
    let y = (w.rng.next() * 2.0 - 1.0) * half_size;
    let rotation = Angle::new(w.rng.next() * 2.0 * detmath::PI);
    let velocity = if t.hulk { crate::math::Vec2::new(0.0, 0.0) } else { rotation.unit_vector().scale(t.ship_speed) };
    placed(Position::new(x, y), velocity, rotation)
}

/// `populationTarget`.
fn population_target(avg_ships: f64) -> f64 {
    const MAX_NPC_POPULATION: f64 = 12.0;
    if avg_ships <= 0.0 {
        return 0.0;
    }
    detmath::js_min(MAX_NPC_POPULATION, detmath::round(avg_ships))
}

/// `entrantSpawnBits`: of the pilot whose ship has the lowest uuid.
fn entrant_spawn_bits(w: &World, data: &Data, sd: &SpawnData) -> SpawnBits {
    let first = w.kinds.ships.iter().map(|&i| &w.entities[i as usize]).filter(|e| e.c.player.is_some())
        .min_by(|a, b| data.uuid_cmp(a.uuid, b.uuid)).expect("an entrant");
    let own = crate::systems::reputation::pilot_of(w, first.uuid, &first.c).and_then(|p| p.bits.as_ref()); // missions track
    SpawnBits::Latched(own.map_or(0, |own| sd.tests.read.iter().enumerate()
        .fold(0, |set, (k, b)| if own.contains(b) { set | 1 << k } else { set })))
}

/// `latchSpawnBits`, somebody having entered.
fn latch_spawn_bits(w: &World, data: &Data, sp: &mut Spawner) {
    let sd = data.travel.spawn.as_ref().expect("the spawner's data");
    if sp.bits != SpawnBits::Absent || sd.tests.read.is_empty() {
        return;
    }
    sp.bits = entrant_spawn_bits(w, data, sd);
    if let Some(avg) = sp.avg_ships.filter(|_| sp.target_count == 0.0 && !sd.tables(sp.bits).entries.is_empty()) {
        sp.target_count = population_target(avg);
        sp.next_spawn = 0.0;
    }
}

/// `populateForEntrant`, and in it `spawnListedPersons`.
fn populate_for_entrant(w: &mut World, data: &Data, sp: &mut Spawner, now: f64) {
    let sd = data.travel.spawn.as_ref().expect("the spawner's data");
    sp.awaiting_entrant = false;
    if !sd.tests.read.is_empty() {
        sp.bits = entrant_spawn_bits(w, data, sd);
    }
    let tables = sd.tables(sp.bits);
    sp.target_count = if tables.entries.is_empty() { 0.0 } else { population_target(sp.avg_ships.unwrap_or(0.0)) };
    let mut population = 0.0;
    for _ in 0..100 {
        if population >= sp.target_count {
            break;
        }
        population += spawn_npc(w, data, sp, now, false) as f64;
    }
    for &(k, chance) in tables.pers.iter().filter(|p| sd.pers[p.0].listed) {
        if w.rng.next() * 100.0 < chance {
            spawn_pers(w, sd, &sd.pers[k], false);
        }
    }
}

/// npc_spawn_plugin.ts `gateEmergenceKinematics`.
fn gate_emergence(gate: Position, heading: Angle, top_speed: f64) -> MovementState {
    placed(Position::new(gate.x(), gate.y()),
        heading.unit_vector().scale(top_speed * GATE_EMERGENCE_SPEED_FACTOR), heading)
}

/// npc_spawn_plugin.ts `emergeGateArrivals`.
fn emerge_gate_arrivals(w: &mut World, data: &Data, sp: &mut Spawner, now: f64) {
    let n = sp.n_gate as usize;
    if n == 0 {
        return;
    }
    let is_due = |a: &GateArrival| a.emerge_at <= now + 1e-6;
    let all = sp.gate_arrivals;
    if !all[..n].iter().any(is_due) {
        return;
    }
    let mut rest = [GateArrival::default(); MAX_GATE_ARRIVALS];
    let mut k = 0;
    for a in all[..n].iter().filter(|a| !is_due(a)) {
        rest[k] = *a;
        k += 1;
    }
    sp.gate_arrivals = rest;
    sp.n_gate = k as u8;
    let sd = data.travel.spawn.as_ref().unwrap();
    for a in all[..n].iter().filter(|a| is_due(a)) {
        let Some(gate) = w.get(a.gate).and_then(|g| g.c.movement).map(|m| m.position) else { continue };
        let t = &sd.templates[a.template as usize];
        let entry = &sd.entries[a.entry as usize];
        let heading = Angle::new(a.heading);
        let ms = gate_emergence(gate, heading, t.ship_speed);
        match &entry.fleet {
            // leaveFromGate: the lead alone (its escorts follow it out).
            Some(f) => { spawn_fleet(w, data, f, ms, Some(heading.angle)); }
            None => { insert_spawned(w, sd, t, ms, entry, Some(heading.angle)); }
        }
    }
}

/// npc_spawn_plugin.ts `spawnNpc`, `at_edge` with the spawner's gate
/// staging.
fn spawn_npc(w: &mut World, data: &Data, sp: &mut Spawner, now: f64, at_edge: bool) -> usize {
    let sd = data.travel.spawn.as_ref().unwrap();
    let tables = sd.tables(sp.bits);
    let pers = maybe_spawn_pers(w, sd, &tables.pers, at_edge);
    let Some(ei) = pick_weighted(w, &tables.entries, |e| e.1).map(|k| tables.entries[k].0) else { return pers };
    let entry = &sd.entries[ei];
    let ti = match &entry.fleet {
        Some(f) => f.lead,
        None => {
            let set = sp.bits.set(sd);
            let ships: Vec<(usize, f64)> = entry.ships.iter().filter(|s| s.2.as_ref().is_none_or(|t| t.passes(set)))
                .map(|s| (s.0, s.1)).collect();
            let Some(k) = pick_weighted(w, &ships, |s| s.1) else { return pers };
            ships[k].0
        }
    };
    if let Some((gate, heading)) = if at_edge { gate_arrival_state(w, data, entry) } else { None } {
        if sp.n_gate as usize >= MAX_GATE_ARRIVALS {
            crate::fault::full("gate arrivals staged", MAX_GATE_ARRIVALS);
            return pers;
        }
        let emerge_at = gate_emerge_time(sp, gate, now);
        sp.gate_arrivals[sp.n_gate as usize] = GateArrival {
            gate, emerge_at, heading: heading.angle, template: ti as u16, entry: ei as u16,
        };
        sp.n_gate += 1;
        return pers;
    }
    let ms = if at_edge { jump_in_state(w) } else { already_there_state(w, &sd.templates[ti]) };
    let inserted: Vec<usize> = match &entry.fleet {
        Some(f) => spawn_fleet(w, data, f, ms, None),
        None => insert_spawned(w, sd, &sd.templates[ti], ms, entry, None).into_iter().collect(),
    };
    if at_edge {
        for &i in &inserted {
            begin_arrival_brake(w, i);
        }
    }
    pers + inserted.len()
}

/// Encodes the spawner's static JSON (`entries`, `persEntries`) the way
/// hashWorld's generic codec path does: objects with sorted keys, undefined
/// skipped.
pub fn encode_json<'d, S: crate::digest::Sink<'d>>(s: &mut S, v: &'d Value) {
    match v {
        Value::Null => s.null(),
        Value::Bool(b) => s.boolean(*b),
        Value::Number(n) => s.num(n.as_f64().unwrap()),
        Value::String(t) => s.str(t),
        Value::Array(a) => {
            s.arr(a.len() as u32);
            for x in a {
                encode_json(s, x);
            }
        }
        Value::Object(o) => {
            s.obj();
            for k in crate::systems::weapons::js_keys(o) {
                s.key(k);
                encode_json(s, &o[k]);
            }
            s.end();
        }
    }
}
