//! Static (never snapshotted) data of a room: its genesis uuid names, the id prefix, and with
//! them the game's tables (crate::tables). Built once by `scene::load_bundle`.

use crate::reused::{CargoKey, GoneNo, Id, KindNo, NameNo, Number, PeerNo, Rows, StaticNo, Table, TABLES};
use crate::tables::GameTables;
use crate::world::{IdKind, Uuid};
use serde_json::Value;
use std::sync::Arc;

/// Which slice stage (rust/slices.json) the bundle was made for. `crate::step`
/// runs that stage's systems, in that stage's TS order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Stage {
    #[default]
    Flight,
    Weapons,
    Combat,
    /// combat + the thin NPC AI slice (rust/README.md "AI slice").
    Ai,
    /// ai + travel and spawning (rust/README.md "Travel stage"): live
    /// planets, NPC departure jumps, the spawner, arrivals, gravity.
    Travel,
    /// travel + the combat remainder (ionization, cloaks, point defense,
    /// beams, ...; rust/README.md "Combat remainder").
    Combat2,
    /// combat2 + ship and outfit state (rust/README.md "Ship stage").
    Ship,
    /// ship + asteroids, debris, scoops, reinforcements, defence fleets
    /// and the spawner's fleets and përs (rust/README.md "Encounters stage").
    Encounters,
    /// encounters + the full NPC AI (rust/README.md "Ai2 stage"): the union
    /// of the wave 3 tracks merged so far.
    Ai2,
    /// ai2 + escorts and fighter bays (rust/README.md "Escorts stage"): the
    /// union of the wave 3 tracks.
    Escorts,
    // ---- player track
    /// escorts + ships flown by players (rust/README.md "Player stage").
    Player,
    // ---- missions track
    /// player_escorts + missions, records and contraband verdicts (rust/README.md
    /// "Missions stage"): the union of the wave 4 tracks.
    Missions,
    // ---- player-escorts track
    /// player + the players' own escorts, fighters and orders
    /// (rust/README.md "Player escorts stage").
    PlayerEscorts,
}

impl Stage {
    /// Whether the stage runs the combat systems (combat, and ai on top).
    pub fn has_combat(self) -> bool {
        matches!(self, Stage::Combat | Stage::Ai) || self.has_travel()
    }
    /// Whether its ships fire.
    pub fn is_armed(self) -> bool {
        self == Stage::Weapons || self.has_combat()
    }
    /// Whether the stage runs the NPC AI slice (ai, and travel / combat2 /
    /// ship on top).
    pub fn has_ai(self) -> bool {
        self == Stage::Ai || self.has_travel()
    }
    /// Whether the stage runs the travel slice (travel, and combat2 / ship
    /// on top).
    pub fn has_travel(self) -> bool {
        self == Stage::Travel || self.has_combat2()
    }
    /// Whether the stage runs the combat remainder (combat2, and ship on
    /// top).
    pub fn has_combat2(self) -> bool {
        self == Stage::Combat2 || self.has_ship()
    }
    /// Whether the stage runs the ship and outfit state systems.
    #[inline(always)]
    pub fn has_ship(self) -> bool {
        self == Stage::Ship || self.has_encounters()
    }
    /// Whether the stage runs the encounter systems (asteroids,
    /// reinforcements, defence fleets; track C). These stages also keep
    /// ships' `NpcExtra` (system holds, a defender's landing).
    #[inline(always)]
    pub fn has_encounters(self) -> bool {
        self == Stage::Encounters || self.has_ai2()
    }
    /// Whether the stage runs the full NPC AI (crate::systems::ai2).
    #[inline(always)]
    pub fn has_ai2(self) -> bool {
        self == Stage::Ai2 || self.has_escorts()
    }
    /// Whether the stage runs the escort and fighter-bay systems.
    #[inline(always)]
    pub fn has_escorts(self) -> bool {
        self == Stage::Escorts || self.has_player()
    }
    /// Whether the stage runs players' ships (crate::systems::player). What a
    /// hook asks each step is `player::any`: is there one here at all?
    #[inline(always)]
    pub fn has_player(self) -> bool {
        self == Stage::Player || self.has_player_escorts()
    }
    /// Whether the stage runs the mission systems.
    #[inline(always)]
    pub fn has_missions(self) -> bool {
        self == Stage::Missions
    }
    /// Whether the stage runs a player's escorts
    /// (crate::systems::player_escorts).
    #[inline(always)]
    pub fn has_player_escorts(self) -> bool {
        self == Stage::PlayerEscorts || self.has_missions()
    }
    /// The slices.json name ("flight", "weapons", "combat"), used in the
    /// "unsupported in the <stage> stage" load errors.
    pub fn name(self) -> &'static str {
        match self {
            Stage::Flight => "flight",
            Stage::Weapons => "weapons",
            Stage::Combat => "combat",
            Stage::Ai => "ai",
            Stage::Travel => "travel",
            Stage::Combat2 => "combat2",
            Stage::Ship => "ship",
            Stage::Encounters => "encounters",
            Stage::Ai2 => "ai2",
            Stage::Escorts => "escorts",
            Stage::Player => "player",
            Stage::Missions => "missions",
            Stage::PlayerEscorts => "player_escorts",
        }
    }
}

/// novadatainterface weapon_data.ts `WeaponDamage` (a wëap's `damage`, a
/// blast's BlastComponent).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Damage {
    pub shield: f64,
    pub armor: f64,
    pub ionization: f64,
    /// wëap IonizeColor (`damage.ionizationColor`, painted by an ionizing
    /// hit; combat2 stage).
    pub ionization_color: f64,
    pub pass_through_shield: f64,
    pub knockback: f64,
    /// `disableOnly` (wëap Flags2 0x1000); absent = false.
    pub disable_only: bool,
}

/// wëap type (novadatainterface weapon_data.ts `type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WeaponType {
    Projectile,
    Beam,
    Bay,
    Other,
}

/// wëap guidance (novadatainterface weapon_data.ts `guidance`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuidanceKind {
    Unguided,
    Guided,
    Turret,
    Rocket,
    FrontQuadrant,
    RearQuadrant,
    /// Guidance 5. No rule of the simulation names it: it is launched along the
    /// firer's heading like a gun's shot (weapons.rs) and flies straight on, an
    /// NPC drops it at any bearing (npc.rs `weapon_bears`), no miner uses it.
    FreefallBomb,
    PointDefense,
    PointDefenseBeam,
    Beam,
    BeamTurret,
    Bay,
    Other,
}

/// wëap `exitType`: which of the firing shän's exit point lists to cycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitType {
    Center,
    Gun,
    Turret,
    Guided,
    Beam,
}

/// wëap `ammoType`.
#[derive(Debug, Clone, PartialEq)]
pub enum AmmoType {
    Unlimited,
    /// `['energy', cost]`: drawn from FuelComponent (not in the slice).
    Energy(f64),
    /// `['weapon', sourceWeaponId]`: outfits whose `ammoFor` is that id.
    Weapon(String),
}

/// wëap Seeker bits (SeekerFlags) but 0x0001, which
/// `GameTables::pass_over_asteroids` holds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SeekerFlags {
    pub decoyed_by_asteroids: bool,
    pub confused_by_interference: bool,
    pub turns_away_if_jammed: bool,
    pub attack_parent_if_jammed: bool,
}

/// The wëap fields the weapons stage reads, parsed once from the bundle's
/// game data. Fields a non-projectile wëap lacks parse as 0/false.
#[derive(Debug, Clone)]
pub struct WeaponInfo {
    pub id: String,
    /// wëap `name` (a shot's TS entity name; crate::digest).
    pub name: String,
    pub kind: WeaponType,
    pub guidance: GuidanceKind,
    pub accuracy: f64,
    pub ammo: AmmoType,
    pub burst_count: f64,
    pub burst_reload: f64,
    pub reload: f64,
    pub fire_simultaneously: bool,
    pub exit_type: ExitType,
    pub fires_from_closest_to_target: bool,
    pub fires_at_fixed_angle: bool,
    pub cant_fire_until_shot_expires: bool,
    pub npc_cant_use: bool,
    pub dont_fire_at_fast_ships: bool,
    pub one_ammo_per_burst: bool,
    pub shot_duration: f64,
    pub shot_speed: f64,
    /// physics.speed / acceleration / turnRate / shield / armor / recharges
    pub speed: f64,
    pub acceleration: f64,
    pub turn_rate: f64,
    pub shield: f64,
    pub shield_recharge: f64,
    pub armor: f64,
    pub armor_recharge: f64,
    /// `turretBlindSpots` [front, sides, rear]
    pub turret_blind_spots: [bool; 3],
    /// `vulnerableTo.includes('pointDefense')`
    pub vulnerable_to_pd: bool,
    // Flags the stage does not support: checked by `validate_for_weapons`.
    pub exclusive: bool,
    pub destroy_ship_when_firing: bool,
    pub cant_fire_while_ionized: bool,
    /// `fireWhileCloaked` (combat2 stage: a cloaked ship fires only these).
    pub fire_while_cloaked: bool,
    pub has_submunitions: bool,
    pub detonate_when_shot_expires: bool,
    /// `jamVulnerabilities` and `seeker` (combat/jamming_plugin.ts).
    pub jam_vulnerabilities: [f64; 4],
    pub seeker: SeekerFlags,
    // The combat stage's reads.
    pub damage: Damage,
    pub decay: f64,
    pub prox_radius: f64,
    pub prox_safety: f64,
    pub prox_hit_all: bool,
    pub blast_radius: f64,
    pub blast_hurts_firing_ship: bool,
    /// `vulnerableTo` as a TypeSet (CollisionVulnerability when non-empty).
    pub vulnerable_to: crate::collision::TypeSet,
    /// The ProjectileWeaponEntry's CollisionHitter `hitTypes`.
    pub hit_types: crate::collision::TypeSet,
    /// Hull template of `animation.images.baseImage.id` (hullFromAnimation),
    /// None when the bundle has no hulls for that sheet.
    pub hull_template: Option<u32>,
    /// `animation.images.baseImage.frames` (ProjectileAnimationProvider's
    /// AnimationComponent, as hull posing reads it).
    pub anim_frames: Option<crate::collision::AnimFrames>,
    // ---- combat remainder (combat2)
    /// `submunitions`, in data order (crate::systems::weapons::fire_subs).
    pub submunitions: Vec<Submunition>,
    /// A BeamWeaponData wëap's beam fields (crate::systems::beams); None
    /// for every other type.
    pub beam: Option<BeamInfo>,
    /// `sound` and `loopSound`: the display's (crate::outbox).
    pub sound: Option<String>,
    pub loop_sound: Option<bool>,
}

/// novadatainterface weapon_data.ts BeamWeaponData's fields the beams read:
/// `beamAnimation.length` / `.width`, `onScreenDuration` (`shotDuration`
/// is WeaponInfo's).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BeamInfo {
    pub length: f64,
    pub width: f64,
    pub on_screen_duration: Option<f64>,
}

/// One wëap submunition entry (novadatainterface weapon_data.ts
/// `SubmunitionType`), its wëap resolved to an index into `Data::weapons`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Submunition {
    pub weapon: u16,
    pub count: f64,
    pub theta: f64,
    pub limit: f64,
    pub fire_at_nearest: bool,
    pub sub_if_expire: bool,
}

/// The oütf fields the stage reads.
#[derive(Debug, Clone)]
pub struct OutfitInfo {
    pub id: String,
    pub ammo_for: Option<String>,
}

/// One exit point list: up to 8 `[x, y, z]` entries.
pub const MAX_EXIT_POINTS: usize = 8;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ExitList {
    pub len: usize,
    pub points: [[f64; 3]; MAX_EXIT_POINTS],
}

/// The bundle's `otherIds`: "Planet", and whose animation there is ("planet", "asteroid", "asteroidDebris").
#[derive(Debug, Default)]
pub struct Others(std::collections::HashMap<String, std::collections::HashSet<String>>);

impl Others {
    pub fn load(b: &Value) -> Result<Others, String> {
        let of = |ids: &Value| -> Option<std::collections::HashSet<String>> { ids.as_array()?.iter().map(|id| id.as_str().map(str::to_string)).collect() };
        ["Planet", "planet", "asteroid", "asteroidDebris"].into_iter().map(|k| Some((k.to_string(), of(&b["otherIds"][k])?)))
            .collect::<Option<_>>().map(Others).ok_or("bundle has no `otherIds`".into())
    }

    pub fn has(&self, of: &str, id: &str) -> bool {
        self.0.get(of).is_some_and(|ids| ids.contains(id))
    }
}

/// The parts of a ship that come from ShipData alone: `deriveShipVulnerability`, and
/// `ShipData.animation`.
#[derive(Debug, Clone, Copy, Default)]
pub struct ShipLook {
    pub vulnerable_to: crate::collision::TypeSet,
    pub animation: u16,
    pub anim_frames: Option<crate::collision::AnimFrames>,
    pub anim_template: Option<u32>,
}

/// An AnimationComponent's `exitPoints` (novadatainterface animation.ts).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ExitPoints {
    pub gun: ExitList,
    pub turret: ExitList,
    pub guided: ExitList,
    pub beam: ExitList,
    pub up_compress: [f64; 2],
    pub down_compress: [f64; 2],
}

impl ExitPoints {
    pub fn list(&self, t: ExitType) -> &ExitList {
        match t {
            ExitType::Gun => &self.gun,
            ExitType::Turret => &self.turret,
            ExitType::Guided => &self.guided,
            ExitType::Beam => &self.beam,
            ExitType::Center => unreachable!("center has no exit list"),
        }
    }
}

/// What belongs to one room, with the game's tables, which it shares (crate::tables) and reads as if they were its own.
#[derive(Debug, Default)]
pub struct Data {
    /// (Nobody writes to them: there is no `DerefMut`, here or anywhere.)
    pub(crate) game: Arc<GameTables>,
    /// The bundle is still being read (`outfit_verdicts`).
    pub(crate) loading: bool,
    /// While a bundle loads: the lists of the ship parts being parsed that are
    /// not inline. They go on with the parts (`ShipParts::moved`).
    pub spill: crate::spill::Spill,
    /// IdFactory instance prefix (the system id, e.g. "nova:128").
    pub instance: String,
    /// Genesis uuid strings, indexed by `Uuid::Genesis(i)`.
    pub genesis_names: Vec<String>,
    /// The number of each, once a bundle's are all known (empty: look through them).
    pub(crate) genesis_index: std::collections::BTreeMap<String, u32>,
    /// Other fixed uuid strings, indexed by `Uuid::Named(i)` (`intern`).
    pub names: Table<NameNo, String>,
    /// While a scene or a ship is loaded: the names it says that nobody has, or that the room mints (`know`).
    pub(crate) strangers: std::collections::BTreeMap<String, Uuid>,
    /// IdFactory kind strings beyond the built-in `IdKind`s, indexed by
    /// `IdKind::Other(i)` (`intern_kind`).
    pub id_kinds: Table<KindNo, String>,
    /// Some uuid string holds a character above U+FFFF, where UTF-8 byte
    /// order and JS (UTF-16 code unit) order differ: `uuid_cmp` then
    /// compares UTF-16. Set by `intern`/`intern_kind`/`note_uuid_text`.
    pub astral_uuids: bool,
    /// `uuid_key`'s tables, once the names are all known
    /// (`index_uuid_order`; interning another name drops them).
    pub uuid_order: Option<UuidOrder>,
    /// The numbers of the tables that the bundle's own data names (crate::unused).
    pub(crate) for_good: crate::reused::Marks,
    /// No tick before this one is applied again (crate::unused::free), by any log.
    pub(crate) confirmed: usize,
    /// SystemInterferenceResource.interference (the bundle's
    /// `systemInterference`).
    pub interference: f64,
    /// Distinct AnimationComponent exit point sets, by `Components::animation`: `GameTables::animations`, then the room's.
    pub animations: Vec<ExitPoints>,
    /// What each `limits` rule allows, of the rules the bundle has a table for (crate::rules).
    pub limits: crate::rules::Tables,
    /// The room's rules as it was loaded. (Those in force are the world's: `rules::of`.)
    pub rules: crate::systems::travel::RoomRules,
    /// Distinct static WeaponState fields (`WeaponSlot::statics`): `GameTables::weapon_state_statics`, then the room's.
    pub weapon_state_statics: Table<StaticNo, crate::digest::WeaponStateStatic>,
    /// The same of a wëap whose rounds somebody here has in an oütf of `GameTables::made_from` (`bring`).
    pub(crate) mixed: std::sync::Arc<Vec<crate::systems::player::outfits::Mixed>>,
    /// How many rows `forget_after` cut of the two lists that are no `Table`: `freed` counts them too.
    pub(crate) cut: u64,
    /// TS entities the slice does not simulate (planets, the singleton),
    /// frozen at genesis; hashed by crate::digest.
    pub static_entities: Vec<crate::digest::StaticEntity>,
    /// The travel track's static data: planets, world-entity names, spawn
    /// tables and templates, per-hull jump physics (crate::systems::travel).
    pub travel: crate::systems::travel::TravelData,
    /// CargoComponent keys (commodity / jünk / mission keys), interned at
    /// load: `Cargo` slots index this. `GameTables::cargo_keys`, then the room's.
    pub cargo_keys: Table<CargoKey, String>,
    /// The ids that pilots brought and the data lack.
    pub lacking: Table<GoneNo, String>,
    // ---- escorts and fighter bays (crate::systems::bays::load)
    pub escorts: crate::systems::bays::EscortData,
    // ---- encounters and world objects (crate::systems::encounters::load)
    pub encounters: crate::systems::encounters::EncounterData,
    // ---- the full NPC AI (crate::systems::ai2::finish_load)
    pub ai2: crate::systems::ai2::Ai2Data,
    // ---- ships flown by players (crate::systems::player)
    pub player: crate::systems::player::PlayerData,
    // ---- mission ships (crate::systems::missions::parse_genesis)
    pub missions: crate::systems::missions::MissionData,
    // ---- pilots' records, ranks and holds (crate::systems::reputation)
    pub law: crate::systems::reputation::LawData,
}

impl std::ops::Deref for Data {
    type Target = GameTables;
    #[inline(always)]
    fn deref(&self) -> &GameTables {
        &self.game
    }
}

/// How one key of an oütf's `physics` applies to a ship's (outfit_plugin.ts
/// applyOutfitPhysics).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum OutfitPhysicsKey {
    /// `freeMass`: the outfit's installed mass comes off the ship's.
    FreeMass,
    /// A numeric ShipPhysics key (`PHYS_NUM_KEYS` index): `+= value * count`.
    Num(usize, f64),
    /// A boolean ShipPhysics key (`PHYS_FLAG_KEYS` index): `||= value`.
    Flag(usize, bool),
}

/// The oütf fields the ship derivations read (novadatainterface
/// outfit_data.ts), parsed once from the bundle's game data.
#[derive(Debug, Clone, Default)]
pub struct OutfitShipInfo {
    /// `physics` entries the derivation applies, in Object.entries order
    /// (keys the hull's ShipPhysics lacks are dropped, as TS skips them).
    pub physics: Vec<OutfitPhysicsKey>,
    /// `physics.freeMass` and `massScalesWithShipMass` (installedOutfitMass).
    pub free_mass: f64,
    pub mass_scales: bool,
    /// outfit_plugin.ts `outfitChangesPhysics`.
    pub changes_physics: bool,
    /// outfit_edits.ts `givesCapability`.
    pub gives_capability: bool,
    /// Non-empty `weapons`, non-zero `jamming` (outfitsEdited's non-round
    /// reassign rule; ammo is `OutfitInfo::ammo_for`).
    pub has_weapons: bool,
    pub jams: bool,
    pub repair_system: bool,
    pub iff: bool,
    /// Stays with its pilot in a prize (oütf Flags 0x0004).
    pub persistent: bool,
    /// `cloak` (CloakData; `can_cloak` unused here).
    pub cloak: crate::components::CloakCapability,
    /// `cloakScanner` (CloakScannerData; `has_scanner` unused here).
    pub cloak_scanner: crate::components::CloakScannerCapability,
}

/// ShipData fields the ship derivations read.
#[derive(Debug, Clone)]
pub struct ShipStateInfo {
    /// ShipData.physics (the hull's own).
    pub physics: crate::components::ShipPhysics,
    /// ShipData.playerFuelRegen (shïp Flags 0x0008).
    pub player_fuel_regen: bool,
    /// ShipData.inheritedJamming.
    pub inherited_jamming: [f64; 4],
}

/// The gövt fields the ai stage reads (novadatainterface govt_data.ts).
#[derive(Debug, Clone, Default)]
pub struct GovtInfo {
    pub id: String,
    pub classes: Vec<f64>,
    pub allies: Vec<f64>,
    pub enemies: Vec<f64>,
    pub max_odds: f64,
    pub skill_mult: f64,
    pub xenophobic: bool,
    pub always_attacks_player: bool,
    pub plunders_before_destroying: bool,
    // ---- ai2 stage
    /// Flags 0x0010 `warshipsRetreatAt25`.
    pub warships_retreat25: bool,
    /// Flags2 0x0040 `prefersHypergates` / 0x0080 `doesntUseHypergates`.
    pub prefers_gates: bool,
    pub no_gates: bool,
    /// Flags 0x0800 `startsDisabled` (a derelict: never captured).
    pub starts_disabled: bool,
    /// Flags2 `noDistressMessages`.
    pub no_distress: bool,
    pub scan_mask: u32,
    /// Flags `attacksPlayerIfCriminal` (local_law.ts enforcesHere).
    pub attacks_player_if_criminal: bool,
    // ---- player track
    /// Flags `ignoredByOtherNosyGovts` (piracy_police.ts).
    pub ignored_by_other_nosy: bool,
}

/// ShipData (derived from the shïp) fields the ai stage reads.
#[derive(Debug, Clone, Copy, Default)]
pub struct ShipAiInfo {
    pub strength: f64,
    pub untargetable: bool,
    // ---- ai2 stage (ShipData.aiFlags, crew)
    pub crew: f64,
    pub swarms: bool,
    pub standoff: bool,
    pub runs_out_of_ammo: bool,
    pub always_burner: bool,
    /// `afterburnerAtAdvancedRating`
    pub advanced_burner: bool,
    pub shuttles: bool,
    pub destroys_asteroids: bool,
    pub scoops_debris: bool,
    pub cloak_flying: bool,
    pub cloak_burst: bool,
    pub cloak_running: bool,
    pub inherited_no_greetings: bool,
}

/// WeaponState's static fields (ship/weapons_state.ts) that are the same for all: `reach`
/// (undefined for an unbounded weapon). (`ammoOutfits` is each ship's own: `weapon_state_statics`.)
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct WeaponReach {
    pub reach: Option<f64>,
    /// WeaponState.subReach (submunition wëaps: their children's reach).
    pub sub_reach: Option<f64>,
    /// WeaponState.turreted (standoffBand, ai2 stage).
    pub turreted: bool,
}

/// Where every uuid's string stands among all others: the rank of each fixed
/// name and of each minted prefix ("instance:kind:").
#[derive(Debug, Clone, Default)]
pub struct UuidOrder {
    genesis: Vec<u64>,
    names: Vec<u64>,
    /// By `kind_slot`.
    kinds: Vec<u64>,
}

/// `Data::interned`: how many rows each table has gained; and what else a record's ships can add to or turn on.
#[derive(Clone, Debug)]
pub(crate) struct Interned {
    rows: [usize; TABLES],
    animations: usize,
    astral_uuids: bool,
    bombs: bool,
    legacy: bool,
    /// (It names rows that go.)
    mixed: std::sync::Arc<Vec<crate::systems::player::outfits::Mixed>>,
}

/// `UuidOrder::kinds`' index.
#[inline(always)]
fn kind_slot(kind: IdKind) -> usize {
    match kind {
        IdKind::Entity => 0,
        IdKind::Projectile => 1,
        IdKind::Beam => 2,
        IdKind::Blast => 3,
        IdKind::ShipExplosion => 4,
        IdKind::Other(i) => 5 + i.at(),
    }
}

/// A key ordering decimal strings of u32s as strings: the digits as a
/// fraction (padded to ten), then the shorter first. Under 2^38.
#[inline(always)]
fn decimal_key(n: u32) -> u64 {
    const POW10: [u64; 11] = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000,
        1_000_000_000, 10_000_000_000];
    let len = if n < 10 { 1 } else { n.ilog10() as usize + 1 };
    (n as u64 * POW10[10 - len]) << 4 | len as u64
}

impl Data {
    /// A room's data on the tables `game`, with nothing of the room yet. It begins with a copy of the three tables that a room adds to.
    pub(crate) fn of(game: Arc<GameTables>) -> Data {
        let mut data = Data { animations: game.animations.clone(), weapon_state_statics: game.weapon_state_statics.clone(),
            cargo_keys: game.cargo_keys.clone(), game, ..Default::default() };
        data.player.any_bombs = data.bombs.iter().any(|b| b.is_some());
        data
    }

    /// Nothing but `game`.
    #[cfg(test)]
    pub(crate) fn on(game: GameTables) -> Data {
        Data::of(Arc::new(game))
    }

    /// The tables, for a test to write in.
    #[cfg(test)]
    pub(crate) fn edit(&mut self) -> &mut GameTables {
        Arc::get_mut(&mut self.game).expect("nobody else has them")
    }

    /// Why nothing may bring an oütf into a room, by its index: while the bundle is read only what is wrong with the oütf itself. (So a
    /// ship with several faults is refused for the same one of them as ever: that, and then its wëaps in their order.)
    pub(crate) fn outfit_verdicts(&self) -> &[Option<String>] {
        if self.loading { &self.outfit_unread } else { &self.outfit_support }
    }

    /// `index_uuid_order`, if a name or a kind has come since.
    pub fn index_uuid_order_if_none(&mut self) {
        if self.uuid_order.is_none() {
            self.index_uuid_order();
        }
    }

    /// Builds `uuid_key`'s tables (the end of loading). A fixed name that
    /// reads as a minted id ("nova:128:asteroid:7", a rock there from the
    /// start) stands among its kind's numbers. Left out, so that `uuid_cmp`
    /// compares the strings themselves, if a name or a prefix continues a
    /// minted prefix in any other way.
    pub fn index_uuid_order(&mut self) {
        self.uuid_order = None;
        let prefix = |k: &str| if self.instance.is_empty() { format!("{}:", k) } else { format!("{}:{}:", self.instance, k) };
        let builtin = [IdKind::Entity, IdKind::Projectile, IdKind::Beam, IdKind::Blast, IdKind::ShipExplosion];
        // (None: a number that is free. It has no place.)
        let prefixes: Vec<Option<String>> = builtin.iter().map(|k| Some(prefix(k.as_str())))
            .chain(self.id_kinds.rows().into_iter().map(|k| k.map(|k| prefix(k)))).collect();
        let names: Vec<Option<&String>> = self.genesis_names.iter().map(Some).chain(self.names.rows()).collect();
        let first = names.len();
        // (prefix, its number) of a name that reads as a minted id.
        let numbered = |s: &str| prefixes.iter().enumerate().find_map(|(k, p)| {
            let p = p.as_ref()?;
            let n: u32 = s.strip_prefix(p.as_str())?.parse().ok()?;
            (format!("{}{}", p, n) == s).then_some((k, n))
        });
        let like_minted: Vec<Option<(usize, u32)>> = names.iter().map(|s| numbered(s.as_ref()?)).collect();
        let mut all: Vec<(Vec<u16>, usize)> = names.iter().map(|s| s.map(|s| s.as_str())).chain(prefixes.iter().map(|s| s.as_deref()))
            .enumerate().filter(|(i, _)| *i >= first || like_minted[*i].is_none())
            .filter_map(|(i, s)| Some((s?.encode_utf16().collect(), i))).collect();
        all.sort();
        for w in all.windows(2) {
            // What continues a prefix sorts right after it.
            if w[0].0 == w[1].0 || (w[0].1 >= first && w[1].0.starts_with(&w[0].0)) {
                return;
            }
        }
        let mut rank = vec![0u64; first + prefixes.len()];
        for (r, (_, i)) in all.iter().enumerate() {
            rank[*i] = (r as u64) << 38;
        }
        for (i, m) in like_minted.iter().enumerate() {
            if let Some((k, n)) = *m {
                rank[i] = rank[first + k] | decimal_key(n);
            }
        }
        let kinds = rank.split_off(first);
        let names = rank.split_off(self.genesis_names.len());
        self.uuid_order = Some(UuidOrder { genesis: rank, names, kinds });
    }

    /// A number ordering uuids as `uuid_cmp` does (None: no tables, or a
    /// name they cannot rank; see `index_uuid_order`).
    #[inline(always)]
    pub fn uuid_key(&self, u: Uuid) -> Option<u64> {
        let o = self.uuid_order.as_ref()?;
        Some(match u.kind() {
            crate::world::UuidKind::Genesis(i) => o.genesis[i as usize],
            crate::world::UuidKind::Named(i) => o.names[i as usize],
            crate::world::UuidKind::Minted { kind, n } => o.kinds[kind_slot(kind)] | decimal_key(n),
        })
    }

    pub fn format_uuid(&self, u: Uuid) -> String {
        match u.kind() {
            crate::world::UuidKind::Genesis(i) => self.genesis_names[i as usize].clone(),
            crate::world::UuidKind::Named(i) => self.names[NameNo(i)].clone(),
            crate::world::UuidKind::Minted { kind, n } => {
                if self.instance.is_empty() {
                    format!("{}:{}", self.kind_str(kind), n)
                } else {
                    format!("{}:{}:{}", self.instance, self.kind_str(kind), n)
                }
            }
        }
    }

    /// The IdFactory kind string of `kind`.
    #[inline]
    pub fn kind_str(&self, kind: IdKind) -> &str {
        match kind {
            IdKind::Other(i) => &self.id_kinds[i],
            k => k.as_str(),
        }
    }

    /// Interns a fixed uuid string (load time: `Data` is immutable during
    /// a run): the `Uuid` that formats as `name`. A genesis name gives its
    /// `Genesis` uuid; the same name always gives the same uuid.
    pub fn intern(&mut self, name: &str) -> Uuid {
        if let Some(u) = self.parse_uuid(name) {
            return u;
        }
        if let Some(u) = self.intern_minted(name) {
            // (`parse_uuid` finds a name the room mints only while it loads.)
            self.strangers.insert(name.to_string(), u);
            return u;
        }
        self.note_uuid_text(name);
        Uuid::Named(self.names.add(name.to_string()).0)
    }

    /// The uuid of a fixed name interned at load. Panics (loudly) for a
    /// name nobody interned: add it at load where the scene's names are
    /// known.
    pub fn named(&self, name: &str) -> Uuid {
        self.parse_input_uuid(name).unwrap_or_else(|| panic!("uuid {:?} was not interned at load (Data::intern)", name))
    }

    /// Interns an IdFactory kind string (load time).
    pub fn intern_kind(&mut self, kind: &str) -> IdKind {
        for k in [IdKind::Entity, IdKind::Projectile, IdKind::Beam, IdKind::Blast, IdKind::ShipExplosion] {
            if k.as_str() == kind {
                return k;
            }
        }
        if let Some(i) = self.id_kinds.find(kind) {
            return IdKind::Other(i);
        }
        self.note_uuid_text(kind);
        IdKind::Other(self.id_kinds.add(kind.to_string()))
    }

    /// Records text that goes into uuid strings (genesis names, the
    /// instance) for `uuid_cmp`'s UTF-16 fallback. All uuids have to be ranked again.
    pub fn note_uuid_text(&mut self, s: &str) {
        self.uuid_order = None;
        self.astral_uuids |= s.chars().any(|c| c as u32 > 0xFFFF);
    }

    /// TS `a < b` / `a > b` on the uuid STRINGS (what findCollisions orders
    /// pairs by), without allocating or formatting: the bytes of each
    /// string are produced piecewise (name, or instance ':' kind ':' digits)
    /// and compared lexicographically. By `uuid_key` when it can.
    #[inline]
    pub fn uuid_cmp(&self, a: Uuid, b: Uuid) -> std::cmp::Ordering {
        match (self.uuid_key(a), self.uuid_key(b)) {
            (Some(a), Some(b)) => a.cmp(&b),
            _ => self.uuid_cmp_strings(a, b),
        }
    }

    #[inline(never)]
    fn uuid_cmp_strings(&self, a: Uuid, b: Uuid) -> std::cmp::Ordering {
        if a == b {
            return std::cmp::Ordering::Equal;
        }
        let mut da = [0u8; 10];
        let mut db = [0u8; 10];
        let pa = self.uuid_pieces(a, &mut da);
        let pb = self.uuid_pieces(b, &mut db);
        if self.astral_uuids {
            return self.format_uuid(a).encode_utf16().cmp(self.format_uuid(b).encode_utf16());
        }
        // Without astral characters UTF-8 byte order = UTF-16 code unit order.
        pa.iter().flat_map(|p| p.iter()).cmp(pb.iter().flat_map(|p| p.iter()))
    }

    /// The uuid string as up to five byte pieces (`format_uuid` without the
    /// allocation); `digits` holds the decimal count of a minted id.
    #[inline]
    fn uuid_pieces<'a>(&'a self, u: Uuid, digits: &'a mut [u8; 10]) -> [&'a [u8]; 5] {
        match u.kind() {
            crate::world::UuidKind::Genesis(i) => [self.genesis_names[i as usize].as_bytes(), b"", b"", b"", b""],
            crate::world::UuidKind::Named(i) => [self.names[NameNo(i)].as_bytes(), b"", b"", b"", b""],
            crate::world::UuidKind::Minted { kind, n } => {
                let mut k = digits.len();
                let mut v = n;
                loop {
                    k -= 1;
                    digits[k] = b'0' + (v % 10) as u8;
                    v /= 10;
                    if v == 0 {
                        break;
                    }
                }
                let (inst, sep): (&[u8], &[u8]) = if self.instance.is_empty() { (b"", b"") }
                    else { (self.instance.as_bytes(), b":") };
                [inst, sep, self.kind_str(kind).as_bytes(), b":", &digits[k..]]
            }
        }
    }

    /// Inverse of `format_uuid` for uuids that appear in inputs/genesis.
    pub fn parse_uuid(&self, s: &str) -> Option<Uuid> {
        let at = if self.genesis_index.is_empty() { self.genesis_names.iter().position(|n| n == s).map(|i| i as u32) }
            else { self.genesis_index.get(s).copied() };
        if let Some(i) = at {
            return Some(Uuid::Genesis(i));
        }
        self.names.find(s).map(|i| Uuid::Named(i.0))
            .or_else(|| self.strangers.get(s).copied())
    }

    // ---- player track
    /// The uuid a string of the players' inputs names: `parse_uuid`, or one
    /// the IdFactory mints during the run.
    pub fn parse_input_uuid(&self, s: &str) -> Option<Uuid> {
        self.parse_uuid(s).or_else(|| {
            let (prefix, n) = s.rsplit_once(':')?;
            let n: u32 = n.parse().ok()?;
            let kind = if self.instance.is_empty() { prefix }
                else { prefix.strip_prefix(self.instance.as_str())?.strip_prefix(':')? };
            let kind = [IdKind::Entity, IdKind::Projectile, IdKind::Beam, IdKind::Blast, IdKind::ShipExplosion]
                .into_iter().find(|k| k.as_str() == kind)
                .or_else(|| self.id_kinds.find(kind).map(IdKind::Other))?;
            let u = Uuid::minted(kind, n);
            (self.format_uuid(u) == s).then_some(u)
        })
    }

    /// The tables whose rows come and go: each kind of number (crate::reused) has one.
    pub(crate) fn tables(&self) -> [(&'static str, &dyn Rows); TABLES] {
        [("names", &self.names), ("id_kinds", &self.id_kinds), ("peers", &self.player.peers), ("cargo_keys", &self.cargo_keys),
            ("mission strings", &self.missions.strings), ("missions", &self.missions.defs), ("pilots' strings", &self.law.strings),
            ("notices", &self.law.notices), ("carried", &self.law.carried), ("calls", &self.player.calls), ("stellars", &self.player.spobs),
            ("lacking", &self.lacking), ("weapon statics", &self.weapon_state_statics)]
    }
    pub(crate) fn tables_mut(&mut self) -> [&mut dyn Rows; TABLES] {
        [&mut self.names, &mut self.id_kinds, &mut self.player.peers, &mut self.cargo_keys, &mut self.missions.strings, &mut self.missions.defs,
            &mut self.law.strings, &mut self.law.notices, &mut self.law.carried, &mut self.player.calls, &mut self.player.spobs, &mut self.lacking, &mut self.weapon_state_statics]
    }

    /// `id`, which has the place `here` in the table of the data that it is of, or none.
    pub(crate) fn id(&mut self, here: Option<u16>, id: &str) -> Id {
        here.map_or_else(|| Id::Gone(self.lacking.number(id.to_string())), Id::Here)
    }
    /// The text of `id`; `of`: of one that the data has.
    pub(crate) fn id_text<'a>(&'a self, id: Id, of: impl FnOnce(usize) -> &'a String) -> &'a str {
        match id {
            Id::Here(k) => of(k as usize),
            Id::Gone(k) => &self.lacking[k],
        }
    }

    /// Of a slot of a ship's WeaponsState: as it was sent, not what the data say of the wëap now. (An escort may come out
    /// of a save that was made with other plug-ins.)
    #[inline(always)]
    pub(crate) fn reach_of(&self, s: &crate::components::WeaponSlot) -> WeaponReach {
        let st = &self.weapon_state_statics[s.statics];
        WeaponReach { reach: st.reach, sub_reach: st.sub_reach, turreted: st.turreted == Some(true) }
    }
    /// The wëap of a slot of a ship's WeaponsState, which may be one that the data lack.
    pub fn weapon_id(&self, s: &crate::components::WeaponSlot) -> &str {
        self.weapon_text(self.slot_id(s))
    }
    /// The same as what it is told by: all those that the data lack are of one row of `weapons`.
    #[inline(always)]
    pub(crate) fn slot_id(&self, s: &crate::components::WeaponSlot) -> Id {
        match self.is_missing(s.weapon) {
            true => Id::Gone(self.weapon_state_statics[s.statics].missing.expect("its id")),
            false => Id::Here(s.weapon),
        }
    }
    pub(crate) fn weapon_text(&self, id: Id) -> &str {
        self.id_text(id, |k| &self.weapons[k].id)
    }

    /// What there is now: `forget_after` takes back what comes later. (Since `begin_log`.)
    pub(crate) fn interned(&self) -> Interned {
        Interned { rows: self.tables().map(|t| t.1.added()), animations: self.animations.len(),
            astral_uuids: self.astral_uuids, bombs: self.player.any_bombs, legacy: self.ai2.legacy, mixed: self.mixed.clone() }
    }

    /// (`uuid_order` is then to be made again.)
    pub(crate) fn forget_after(&mut self, n: &Interned) {
        let Interned { rows, animations, astral_uuids, bombs, legacy, ref mixed } = *n;
        let mut some = self.tables_mut().into_iter().zip(rows).map(|(t, n)| t.forget(n)).collect::<Vec<_>>().into_iter();
        if [some.next(), some.next()].contains(&Some(true)) {
            self.uuid_order = None;
        }
        self.escorts.peer_kinds.truncate(self.player.peers.len());
        // (Nobody can have seen these: they came since the log was begun. They are counted so that nothing hangs on that.)
        self.cut += (self.animations.len() - animations) as u64;
        self.animations.truncate(animations);
        (self.astral_uuids, self.player.any_bombs, self.ai2.legacy) = (astral_uuids, bombs, legacy);
        self.mixed = mixed.clone();
        self.strangers.clear();
    }

    /// A log is about to be read: what the tables have now stays.
    pub(crate) fn begin_log(&mut self) {
        self.tables_mut().into_iter().for_each(|t| t.begin());
    }

    /// The number of `peer`, which gets one if it is new, and its fighters their kind of uuid.
    pub fn peer(&mut self, peer: &str) -> PeerNo {
        self.player.peers.find(peer).unwrap_or_else(|| {
            let p = self.player.peers.add(peer.to_string());
            crate::systems::bays::name_bay(self, p);
            p
        })
    }

    /// Makes `name` known to the loaders, whoever has it.
    pub(crate) fn know(&mut self, name: &str) -> Uuid {
        self.parse_uuid(name).unwrap_or_else(|| {
            let u = self.input_uuid(name);
            self.strangers.insert(name.to_string(), u);
            u
        })
    }

    /// `parse_input_uuid`; a name nothing in the scene has or will have is
    /// interned: no entity is found by it. (missions track)
    ///
    /// One string is one uuid: see `intern_minted`.
    pub fn input_uuid(&mut self, s: &str) -> Uuid {
        if let Some(u) = self.parse_input_uuid(s) {
            return u;
        }
        self.intern_minted(s).unwrap_or_else(|| self.intern(s))
    }

    /// The uuid of a name the IdFactory of this room gives, whether or not anything has it yet: a fighter of a
    /// peer who is not here (yet), or an NPC whom a pilot met here before the room was opened again. Its kind
    /// gets its number now, so that the ship is that name's when it comes.
    pub(crate) fn intern_minted(&mut self, s: &str) -> Option<Uuid> {
        const KINDS: [&str; 8] = ["npc", "asteroid", "debris", "entity", "projectile", "beam", "blast", "shipExplosion"];
        let own = if self.instance.is_empty() { s } else { s.strip_prefix(&self.instance)?.strip_prefix(':')? };
        let (kind, digits) = own.rsplit_once(':').filter(|(k, _)| k.starts_with("bay:") || KINDS.contains(k))?;
        let n = digits.parse::<u32>().ok().filter(|n| n.to_string() == digits)?;
        Some(Uuid::minted(self.intern_kind(kind), n))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::IdKind;

    /// A fighter of a pilot who is yet to come, named before he launches it.
    #[test]
    fn one_string_is_one_uuid() {
        let mut d = Data { instance: "nova:128".into(), ..Default::default() };
        d.begin_log();
        let before = d.interned();
        let named = ["nova:128:bay:x:7", "nova:128:bay:x:07", "nova:128:bay:x", "bay:x:7", "nova:128:bay:x:-1", "nova:128:npc:7"].map(|s| (s, d.input_uuid(s)));
        for (s, u) in named {
            assert_eq!((d.format_uuid(u).as_str(), d.input_uuid(s)), (s, u));
        }
        let kind = d.intern_kind("bay:x");
        assert_eq!(named.map(|n| n.1 == Uuid::minted(kind, 7)), [true, false, false, false, false, false]);
        // An NPC who is yet to be made, and the ship of a pilot who comes in under such a name.
        let npc = d.intern_kind("npc");
        assert_eq!((named[5].1, d.intern("nova:128:npc:8")), (Uuid::minted(npc, 7), Uuid::minted(npc, 8)));
        // A log that is refused takes the kind with it.
        d.forget_after(&before);
        assert_eq!((d.id_kinds.used(), d.names.used(), d.freed()), (0, 0, 6));
    }

    /// Whoever remembers strings by their addresses is told of every one that goes.
    #[test]
    fn what_a_refused_log_takes_back_is_counted() {
        let mut d = Data::default();
        d.begin_log();
        let before = d.interned();
        d.weapon_state_statics.number(crate::digest::WeaponStateStatic { ammo_outfits: Some(vec!["nova:128".into()]), ..Default::default() });
        d.animations.push(Default::default());
        d.forget_after(&before);
        assert_eq!((d.weapon_state_statics.len(), d.animations.len(), d.freed()), (0, 0, 2));
        d.forget_after(&before);
        assert_eq!(d.freed(), 2);
    }

    #[test]
    fn uuid_cmp_is_string_order() {
        let d = Data { instance: "nova:128".into(), genesis_names: vec!["ship10".into(), "ship2".into()], ..Default::default() };
        use std::cmp::Ordering::*;
        assert_eq!(d.uuid_cmp(Uuid::Genesis(0), Uuid::Genesis(1)), Less);
        let p = |n| Uuid::minted(IdKind::Projectile, n);
        assert_eq!(d.uuid_cmp(p(10), p(9)), Less);
        assert_eq!(d.uuid_cmp(p(9), Uuid::Genesis(0)), Less);
        assert_eq!(d.uuid_cmp(p(9), p(9)), Equal);
    }

    #[test]
    fn uuid_cmp_matches_formatted_strings() {
        let kinds = [IdKind::Entity, IdKind::Projectile, IdKind::Beam, IdKind::Blast, IdKind::ShipExplosion];
        let ns = [0u32, 1, 2, 9, 10, 11, 19, 99, 100, 101, 1000, 12345, u32::MAX];
        for inst in ["", "nova:128", "a", "z"] {
            let d = Data { instance: inst.into(), genesis_names: vec!["ship10".into(), "ship2".into(),
                "nova:128:blast:5".into(), "".into(), "nova:128:".into(), "zz".into()], ..Default::default() };
            let mut us: Vec<Uuid> = (0..6).map(Uuid::Genesis).collect();
            for k in kinds { for n in ns { us.push(Uuid::minted(k, n)); } }
            for &a in &us {
                for &b in &us {
                    assert_eq!(d.uuid_cmp(a, b), d.format_uuid(a).cmp(&d.format_uuid(b)),
                        "{:?} vs {:?} (instance {:?})", a, b, inst);
                }
            }
        }
    }

    #[test]
    fn uuid_keys_order_as_the_strings() {
        let ns = [0u32, 1, 2, 9, 10, 11, 19, 20, 99, 100, 101, 110, 1000, 10000, 12345, 999_999_999, 1_000_000_000, u32::MAX];
        for inst in ["", "nova:128", "a", "z"] {
            let mut d = Data { instance: inst.into(), genesis_names: vec!["ship10".into(), "ship2".into(), "ship".into(),
                "nova:128:".into(), "nova:128".into(), "zz".into(), "beal".into()], ..Default::default() };
            d.intern("npc spawner");
            d.intern("\u{FF61}");
            d.intern("\u{1F600}");
            let mut kinds = vec![IdKind::Entity, IdKind::Projectile, IdKind::Beam, IdKind::Blast, IdKind::ShipExplosion];
            kinds.push(d.intern_kind("bay:sim"));
            kinds.push(d.intern_kind("bay:ship1"));
            kinds.push(d.intern_kind("bay:ship10"));
            d.index_uuid_order();
            let mut us: Vec<Uuid> = (0..7).map(Uuid::Genesis).chain((0..3).map(Uuid::Named)).collect();
            for &k in &kinds { for n in ns { us.push(Uuid::minted(k, n)); } }
            for &a in &us {
                for &b in &us {
                    let strings = d.format_uuid(a).encode_utf16().cmp(d.format_uuid(b).encode_utf16());
                    assert_eq!(d.uuid_key(a).unwrap().cmp(&d.uuid_key(b).unwrap()), strings, "{:?} vs {:?}", a, b);
                    assert_eq!(d.uuid_cmp_strings(a, b), strings);
                }
            }
        }
        // A name with a number used before has a rank of its own, and so has a kind.
        let mut d = Data::default();
        let (b, c, k) = (d.intern("b"), d.intern("c"), d.intern_kind("bay:b"));
        d.index_uuid_order();
        let mut in_use = crate::reused::Marks::default();
        in_use.add(&c);
        assert!(d.names.keep(&in_use) & d.id_kinds.keep(&in_use));
        let (z, y) = (d.intern("z"), d.intern_kind("bay:z"));
        assert_eq!((z, y), (b, k), "their numbers");
        d.index_uuid_order_if_none();
        for (x, y) in [(z, c), (Uuid::minted(y, 1), c), (z, Uuid::minted(y, 1))] {
            assert_eq!(d.uuid_cmp(x, y), d.format_uuid(x).cmp(&d.format_uuid(y)), "{x:?} vs {y:?}");
        }
        // A name among the numbers of a kind has no rank.
        let mut d = Data { genesis_names: vec!["beam:5x".into()], ..Default::default() };
        d.index_uuid_order();
        assert!(d.uuid_key(Uuid::Genesis(0)).is_none());
    }
}
