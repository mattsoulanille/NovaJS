//! Component structs. Each mirrors one TS component (named in its doc) and
//! carries only the fields the slice reads or writes. Keep them `Copy` or
//! allocation-free where possible: snapshot/restore clones every entity.

use crate::reused::CargoKey;
use crate::collision::{AnimFrames, Hull, TypeSet};
use crate::data::Damage;
use crate::groups::Slot;
use crate::math::{Angle, Position, Vec2};
use crate::spill::{inline, List};
use crate::world::Uuid;

/// TS `MovementStateComponent` ('MovementState',
/// nova_ecs/src/plugins/movement_plugin.ts). Packed to 88 bytes with a
/// `NonZeroU8` flag niche (`Option<MovementState>` is also 88 bytes, down
/// from 112 bytes).
#[derive(Clone, Copy, PartialEq)]
pub struct MovementState {
    /// A TS Position: every write must go through `Position::new` (wrap).
    pub position: Position,
    pub velocity: Vec2,
    pub rotation: Angle,
    pub turning: f64,
    pub accelerating: f64,
    turn_to_raw: u64,
    target_speed_raw: f64,
    teleport_count_raw: f64,
    pub turn_back: bool,
    /// Bit 0 = 1 (niche for `Option<MovementState>`);
    /// bits 1..=2 = TurnTo kind (0=Absent, 1=Null, 2=Angle, 3=Target);
    /// bit 3 = has target_speed;
    /// bit 4 = has teleport_count.
    flags: std::num::NonZeroU8,
}

impl std::fmt::Debug for MovementState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MovementState")
            .field("position", &self.position)
            .field("velocity", &self.velocity)
            .field("rotation", &self.rotation)
            .field("turning", &self.turning)
            .field("turn_back", &self.turn_back)
            .field("accelerating", &self.accelerating)
            .field("turn_to", &self.turn_to())
            .field("target_speed", &self.target_speed())
            .field("teleport_count", &self.teleport_count())
            .finish()
    }
}

/// TS `MovementState.turnTo` (`Angle | string | null`, optional). The
/// systems treat Absent and Null alike (`if (turnTo)`); the whole-state
/// digest does not (an absent key is skipped, null is hashed), so the TS
/// writes are ported as they are: a new shot and DisabledMovementSystem
/// write `null`, a blast has no key, a ship has none until something writes it.
/// `Target` is the string form, a target uuid (ai stage only).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TurnTo {
    Absent,
    Null,
    Angle(Angle),
    Target(Uuid),
}

impl TurnTo {
    #[inline]
    pub fn angle(self) -> Option<Angle> {
        match self {
            TurnTo::Angle(a) => Some(a),
            _ => None,
        }
    }
    #[inline]
    pub fn target(self) -> Option<Uuid> {
        match self {
            TurnTo::Target(u) => Some(u),
            _ => None,
        }
    }
}

impl MovementState {
    const TURN_TO_MASK: u8 = 0b0000_0110;
    const TURN_TO_SHIFT: u8 = 1;
    const HAS_TARGET_SPEED: u8 = 1 << 3;
    const HAS_TELEPORT_COUNT: u8 = 1 << 4;

    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    pub fn new(
        position: Position,
        velocity: Vec2,
        rotation: Angle,
        turning: f64,
        turn_back: bool,
        accelerating: f64,
        turn_to: TurnTo,
        target_speed: Option<f64>,
        teleport_count: Option<f64>,
    ) -> MovementState {
        let (tt_kind, turn_to_raw) = match turn_to {
            TurnTo::Absent => (0u8, 0u64),
            TurnTo::Null => (1u8, 0u64),
            TurnTo::Angle(a) => (2u8, a.angle.to_bits()),
            TurnTo::Target(u) => (3u8, u.key()),
        };
        let mut flags = 1u8 | (tt_kind << Self::TURN_TO_SHIFT);
        let target_speed_raw = match target_speed {
            Some(v) => { flags |= Self::HAS_TARGET_SPEED; v }
            None => 0.0,
        };
        let teleport_count_raw = match teleport_count {
            Some(v) => { flags |= Self::HAS_TELEPORT_COUNT; v }
            None => 0.0,
        };
        // SAFETY: bit 0 is set, so `flags` is non-zero.
        let flags = unsafe { std::num::NonZeroU8::new_unchecked(flags) };
        MovementState {
            position, velocity, rotation, turning, accelerating,
            turn_to_raw, target_speed_raw, teleport_count_raw, turn_back, flags,
        }
    }

    #[inline(always)]
    pub fn turn_to(&self) -> TurnTo {
        match (self.flags.get() & Self::TURN_TO_MASK) >> Self::TURN_TO_SHIFT {
            0 => TurnTo::Absent,
            1 => TurnTo::Null,
            2 => TurnTo::Angle(Angle { angle: f64::from_bits(self.turn_to_raw) }),
            _ => TurnTo::Target(Uuid::from_key(self.turn_to_raw)),
        }
    }

    #[inline(always)]
    pub fn set_turn_to_val(&mut self, t: TurnTo) {
        let (kind, raw) = match t {
            TurnTo::Absent => (0u8, 0u64),
            TurnTo::Null => (1u8, 0u64),
            TurnTo::Angle(a) => (2u8, a.angle.to_bits()),
            TurnTo::Target(u) => (3u8, u.key()),
        };
        self.turn_to_raw = raw;
        let f = (self.flags.get() & !Self::TURN_TO_MASK) | (kind << Self::TURN_TO_SHIFT);
        // SAFETY: bit 0 stays 1.
        self.flags = unsafe { std::num::NonZeroU8::new_unchecked(f) };
    }

    /// TS `movement.turnTo = angle` / `= null`.
    #[inline(always)]
    pub fn set_turn_to(&mut self, a: Option<Angle>) {
        self.set_turn_to_val(match a {
            Some(a) => TurnTo::Angle(a),
            None => TurnTo::Null,
        });
    }
    /// TS `movement.turnTo = uuid`.
    #[inline(always)]
    pub fn set_turn_to_target(&mut self, u: Uuid) {
        self.set_turn_to_val(TurnTo::Target(u));
    }

    #[inline(always)]
    pub fn target_speed(&self) -> Option<f64> {
        if self.flags.get() & Self::HAS_TARGET_SPEED != 0 { Some(self.target_speed_raw) } else { None }
    }

    #[inline(always)]
    pub fn set_target_speed(&mut self, v: Option<f64>) {
        match v {
            Some(x) => {
                self.target_speed_raw = x;
                // SAFETY: bit 0 stays 1.
                self.flags = unsafe { std::num::NonZeroU8::new_unchecked(self.flags.get() | Self::HAS_TARGET_SPEED) };
            }
            None => {
                self.target_speed_raw = 0.0;
                // SAFETY: bit 0 stays 1.
                self.flags = unsafe { std::num::NonZeroU8::new_unchecked(self.flags.get() & !Self::HAS_TARGET_SPEED) };
            }
        }
    }

    #[inline(always)]
    pub fn teleport_count(&self) -> Option<f64> {
        if self.flags.get() & Self::HAS_TELEPORT_COUNT != 0 { Some(self.teleport_count_raw) } else { None }
    }

    #[inline(always)]
    pub fn set_teleport_count(&mut self, v: Option<f64>) {
        match v {
            Some(x) => {
                self.teleport_count_raw = x;
                // SAFETY: bit 0 stays 1.
                self.flags = unsafe { std::num::NonZeroU8::new_unchecked(self.flags.get() | Self::HAS_TELEPORT_COUNT) };
            }
            None => {
                self.teleport_count_raw = 0.0;
                // SAFETY: bit 0 stays 1.
                self.flags = unsafe { std::num::NonZeroU8::new_unchecked(self.flags.get() & !Self::HAS_TELEPORT_COUNT) };
            }
        }
    }

    #[inline(always)]
    pub(crate) fn packed_flags(&self) -> u8 { self.flags.get() }
    #[inline(always)]
    pub(crate) fn turn_to_raw(&self) -> u64 { self.turn_to_raw }
    #[inline(always)]
    pub(crate) fn target_speed_raw(&self) -> f64 { self.target_speed_raw }
    #[inline(always)]
    pub(crate) fn teleport_count_raw(&self) -> f64 { self.teleport_count_raw }
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    pub(crate) fn from_packed(
        position: Position,
        velocity: Vec2,
        rotation: Angle,
        turning: f64,
        accelerating: f64,
        turn_to_raw: u64,
        target_speed_raw: f64,
        teleport_count_raw: f64,
        turn_back: bool,
        flags: u8,
    ) -> MovementState {
        debug_assert!(flags & 1 == 1);
        // SAFETY: bit 0 of `flags` is 1, so `flags` is non-zero.
        let flags = unsafe { std::num::NonZeroU8::new_unchecked(flags) };
        MovementState {
            position, velocity, rotation, turning, accelerating,
            turn_to_raw, target_speed_raw, teleport_count_raw, turn_back, flags,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MovementType {
    Inertial = 0,
    Inertialess = 1,
    Stationary = 2,
}

/// TS `MovementPhysicsComponent` ('MovementPhysics').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MovementPhysics {
    pub max_velocity: f64,
    pub turn_rate: f64,
    pub acceleration: f64,
    pub movement_type: MovementType,
}

/// Which TS entity kind this is, for traces (rust/trace_schema.json).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Ship,
    Projectile,
    Beam,
    /// A blast: BlastComponent (a projectile's ProjectileBlastSystem blast or
    /// a ship's ShipExplosionBlastSystem explosion).
    Blast,
    /// One of the world's own entities (travel track): a planet, the
    /// `singleton`, the `npc spawner`. Untraced (no trace_schema kind);
    /// its components live in `Components::movement` / `create_time` and
    /// the `WorldEntityState` group (crate::systems::travel).
    World,
    /// A tombstone: an entity removed during the current step (all its
    /// components gone). `World::compact` drops tombstones at the end of
    /// every step, so none exists between steps (snapshots, traces, inputs).
    Removed,
}

/// TS `DisabledComponent` (ship/disabled_component.ts). `hulk` is held
/// in `NpcExtra::hulk` (ai2 stage; refused before). Packed to 16 bytes with a
/// `NonZeroU8` niche (`Option<Disabled>` is also 16 bytes, down from 24 bytes).
#[derive(Clone, Copy, PartialEq)]
pub struct Disabled {
    repair_at_raw: f64,
    /// 1 = `repair_at` absent, 2 = `repair_at` present.
    tag: std::num::NonZeroU8,
}

impl std::fmt::Debug for Disabled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Disabled").field("repair_at", &self.repair_at()).finish()
    }
}

impl Disabled {
    #[inline(always)]
    pub const fn new(repair_at: Option<f64>) -> Disabled {
        match repair_at {
            None => Disabled {
                repair_at_raw: 0.0,
                // SAFETY: 1 is non-zero.
                tag: unsafe { std::num::NonZeroU8::new_unchecked(1) },
            },
            Some(v) => Disabled {
                repair_at_raw: v,
                // SAFETY: 2 is non-zero.
                tag: unsafe { std::num::NonZeroU8::new_unchecked(2) },
            },
        }
    }

    #[inline(always)]
    pub fn repair_at(self) -> Option<f64> {
        if self.tag.get() == 2 { Some(self.repair_at_raw) } else { None }
    }

    #[inline(always)]
    pub fn repair_at_mut(&mut self) -> Option<&mut f64> {
        if self.tag.get() == 2 { Some(&mut self.repair_at_raw) } else { None }
    }
}

/// A blast entity's components (combat/blast_plugin.ts,
/// ship_explosion_plugin.ts, projectile_plugin.ts ProjectileBlastSystem).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Blast {
    /// TS `BlastDamageComponent` ('BlastComponent').
    pub damage: Damage,
    /// TS `BlastIgnoreComponent`: a Set of at most one uuid in the slice
    /// (the directly struck entity, or the wreck itself; BLAST_FLOCK_RULE
    /// 'firerFlagSparesFlock' never adds the firer).
    pub ignore: Option<Uuid>,
    /// TS `BlastDone` ('BlastDone'), provided by BlastEndSystem's ProvideArg
    /// on its first visit.
    pub done: Option<bool>,
    /// TS `ShipExplosionComponent` ('ShipExplosion') `.mass`.
    pub ship_explosion_mass: Option<f64>,
    /// What the blast came from, for its entity name (crate::digest):
    /// `${wëap name} Blast` / `${shïp name} Explosion`.
    pub origin: BlastOrigin,
}

/// A blast's origin (see `Blast::origin`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlastOrigin {
    /// ProjectileBlastSystem: index into `Data::weapons`.
    Weapon(u16),
    /// ShipExplosionBlastSystem: index into `Data::ship_ids`.
    Ship(u32),
}

/// Weapons per ship / kinds of outfit per ship held inline; a ship with more has
/// them in `SlotTable::spill` (crate::spill). (Snapshots hold only the used ones.)
pub const INLINE_WEAPONS: usize = inline(16);
pub const INLINE_OUTFITS: usize = inline(32);

/// wëap `fireGroup` as WeaponsState carries it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FireGroup {
    Primary,
    Secondary,
    PointDefense,
    /// No `fireGroup` key: an armed stellar's mount (ai2 stage), or an escort's out of an old save. Neither trigger is its.
    Absent,
    /// Another text (`WeaponStateStatic::fire_group`), which is as good as none.
    Other,
}

/// One TS `WeaponState` (nova ship/weapons_state.ts), the synced per-weapon
/// state. Its fields no system of the slice writes (`reach`, `subReach`,
/// `suicideReach`, `turreted`, `ammoOutfits`) are held once per distinct
/// value set in `Data::weapon_state_statics` (index `statics`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WeaponSlot {
    /// Index into `Data::weapons` (the Map key).
    pub weapon: u16,
    pub count: f64,
    pub firing: bool,
    pub fire_group: FireGroup,
    /// `lastFired`, absent until the first shot.
    pub last_fired: Option<f64>,
    /// Index into `Data::weapon_state_statics` (its reach, `Data::reach_of`; the rest is the digest's).
    pub statics: crate::reused::StaticNo,
    /// `target`: what NPC fire control aimed this weapon at (ai stage;
    /// WeaponsSystem reads it for an AI while `firing`). None = absent.
    pub target: Option<Uuid>,
}

impl WeaponSlot {
    /// What the unused slots past `WeaponsState::n` hold.
    pub const BLANK: WeaponSlot = WeaponSlot { weapon: 0, count: 0.0, firing: false,
        fire_group: FireGroup::Primary, last_fired: None, statics: crate::reused::StaticNo(0), target: None };
}

/// TS `WeaponsStateComponent` ('WeaponsStateComponent'): Map weapon id ->
/// WeaponState, in Map (insertion) order.
pub type WeaponsState = List<WeaponSlot, INLINE_WEAPONS>;

/// TS `WeaponLocalState` (combat/fire_weapon_plugin.ts).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct WeaponLocal {
    pub last_fired: f64,
    pub burst_count: f64,
    pub reloading_burst: bool,
    pub was_firing: bool,
    pub exit_index: f64,
    pub last_shot: Option<Uuid>,
    /// The Map has no such entry yet: a fighter docked before the first look at the
    /// wëaps made them all, and only its bay has one (`WeaponsLocal::entry`).
    pub absent: bool,
}

/// TS `WeaponsComponent` ('WeaponsComponent'): DefaultMap weapon id ->
/// WeaponLocalState. Slot `i` here is slot `i` of `WeaponsState`: its keys are
/// the ship's WeaponsState keys, or none, but for the wëaps that have no entry
/// yet (`WeaponLocal::absent`).
pub type WeaponsLocal = List<WeaponLocal, INLINE_WEAPONS>;

/// The ship-only per-weapon / per-outfit state (3 KB), kept OUT of
/// `Components` in the side table `World::ship_parts` (referenced by
/// `Components::parts`) so the many projectiles and blasts do not carry it:
/// snapshot/restore copies every entity. Only genesis entities have parts in
/// the slice (ships are not spawned mid-run).
#[derive(Debug)]
pub struct ShipParts {
    pub weapons_state: Option<WeaponsState>,
    pub weapons_local: Option<WeaponsLocal>,
    pub outfits: Option<Outfits>,
    /// TS `JammingComponent` (combat/jamming_plugin.ts): the four jamming
    /// strengths JammingProvider sums from the oütfs once. Read by no system
    /// of the slice (jam-vulnerable wëaps fail to load); hashed by
    /// crate::digest.
    pub jamming: Option<[f64; 4]>,
    /// The ai stage's NPC brain (TS `NpcComponent`). Ships only.
    pub npc: Option<Npc>,
    // ---- ship state (the ship track: crate::systems::ship)
    /// TS `ShipPhysicsComponent`: the hull's physics with every owned
    /// outfit's modifiers on top (`deriveShipPhysics`). Derived ('skip'
    /// snapshot policy in TS, re-derived from the outfits at restore); held
    /// here and snapshotted as is, which is the same thing: it always equals
    /// the derivation from the current outfits (`refreshShipPhysics` after
    /// every in-place outfit edit, crate::systems::ship). Not hashed.
    pub ship_physics: Option<ShipPhysics>,
    /// TS `FuelComponent` ('Fuel'): ShipFuelProvider's bounds, FuelRecharge,
    /// energy ammo.
    pub fuel: Option<Stat>,
    /// TS `CargoComponent` ('Cargo'): commodity key -> tons, in Map order.
    pub cargo: Option<Cargo>,
}

impl ShipParts {
    pub const EMPTY: ShipParts = ShipParts { weapons_state: None, weapons_local: None, outfits: None,
        jamming: None, npc: None, ship_physics: None, fuel: None, cargo: None };
    pub fn is_empty(&self) -> bool {
        self.weapons_state.is_none() && self.weapons_local.is_none() && self.outfits.is_none()
            && self.jamming.is_none() && self.npc.is_none() && self.ship_physics.is_none()
            && self.fuel.is_none() && self.cargo.is_none()
    }
}

/// novadatainterface ship_data.ts `ShipPhysics` (SpaceObjectPhysics plus
/// the ship's own fields): every key the TS object has, so the outfit
/// derivation (outfit_plugin.ts applyOutfitPhysics, which adds to any key
/// the hull's physics has) can address each one. `num` / `flag` index them
/// by `PHYS_NUM_KEYS` / `PHYS_FLAG_KEYS`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShipPhysics {
    /// The numeric keys, in `PHYS_NUM_KEYS` order.
    pub num: [f64; PHYS_NUM_KEYS.len()],
    /// The boolean keys, in `PHYS_FLAG_KEYS` order.
    pub flag: [bool; PHYS_FLAG_KEYS.len()],
}

/// The numeric ShipPhysics keys (TS names).
pub const PHYS_NUM_KEYS: [&str; 21] = ["shield", "shieldRecharge", "armor", "armorRecharge",
    "energy", "energyRecharge", "ionization", "deionize", "speed", "acceleration", "turnRate",
    "mass", "freeMass", "freeCargo", "maxGuns", "maxTurrets", "jumpSpeedMult", "jumpDistanceMod",
    "afterburner", "multiJump", "hyperspaceSpeedMod"];
/// The boolean ShipPhysics keys (TS names).
pub const PHYS_FLAG_KEYS: [&str; 4] = ["inertialess", "canJumpWithoutSlowing", "autoRefuel",
    "ignoresGravity"];

/// Indices into `ShipPhysics::num` / `flag`.
pub mod phys {
    pub const SHIELD: usize = 0;
    pub const SHIELD_RECHARGE: usize = 1;
    pub const ARMOR: usize = 2;
    pub const ARMOR_RECHARGE: usize = 3;
    pub const ENERGY: usize = 4;
    pub const ENERGY_RECHARGE: usize = 5;
    pub const IONIZATION: usize = 6;
    pub const DEIONIZE: usize = 7;
    pub const SPEED: usize = 8;
    pub const ACCELERATION: usize = 9;
    pub const TURN_RATE: usize = 10;
    pub const MASS: usize = 11;
    pub const FREE_MASS: usize = 12;
    pub const FREE_CARGO: usize = 13;
    pub const JUMP_SPEED_MULT: usize = 16;
    pub const JUMP_DISTANCE_MOD: usize = 17; // player track
    pub const AFTERBURNER: usize = 18;
    pub const MULTI_JUMP: usize = 19; // player track
    // flags
    pub const INERTIALESS: usize = 0;
    pub const CAN_JUMP_WITHOUT_SLOWING: usize = 1;
    pub const IGNORES_GRAVITY: usize = 3;
}

impl ShipPhysics {
    #[inline] pub fn shield(&self) -> f64 { self.num[phys::SHIELD] }
    #[inline] pub fn shield_recharge(&self) -> f64 { self.num[phys::SHIELD_RECHARGE] }
    #[inline] pub fn armor(&self) -> f64 { self.num[phys::ARMOR] }
    #[inline] pub fn armor_recharge(&self) -> f64 { self.num[phys::ARMOR_RECHARGE] }
    #[inline] pub fn energy(&self) -> f64 { self.num[phys::ENERGY] }
    #[inline] pub fn energy_recharge(&self) -> f64 { self.num[phys::ENERGY_RECHARGE] }
    #[inline] pub fn speed(&self) -> f64 { self.num[phys::SPEED] }
    #[inline] pub fn acceleration(&self) -> f64 { self.num[phys::ACCELERATION] }
    #[inline] pub fn turn_rate(&self) -> f64 { self.num[phys::TURN_RATE] }
    #[inline] pub fn afterburner(&self) -> f64 { self.num[phys::AFTERBURNER] }
    #[inline] pub fn inertialess(&self) -> bool { self.flag[phys::INERTIALESS] }
}

/// ship/cloak_plugin.ts `CloakCapability` (novadatainterface CloakData +
/// `canCloak`), as `deriveCloak` merges a ship's cloaking devices.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct CloakCapability {
    pub is_cloak: bool,
    pub can_cloak: bool,
    pub faster_fading: bool,
    pub hides_from_radar: bool,
    pub drops_shields_on_activate: bool,
    pub deactivates_when_hit: bool,
    pub area_cloak: bool,
    pub fuel_per_second: f64,
    pub shield_per_second: f64,
    pub raw_mod_val: i32,
}

/// ship/cloak_plugin.ts `CloakScannerCapability` (CloakScannerData +
/// `hasScanner`), as `deriveCloakScanner` merges them.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct CloakScannerCapability {
    pub is_cloak_scanner: bool,
    pub has_scanner: bool,
    pub reveals_on_radar: bool,
    pub reveals_on_screen: bool,
    pub targets_untargetable: bool,
    pub targets_cloaked: bool,
    pub raw_mod_val: i32,
}

/// Commodity keys a CargoComponent holds inline (crate::spill).
pub const INLINE_CARGO: usize = inline(64);

/// TS `CargoComponent` (Map commodity key -> tons, in Map order). Keys
/// index `Data::cargo_keys` (interned at load).
/// (`EMPTY`: ShipCargoProvider's `new Map()`.)
pub type Cargo = List<(CargoKey, f64), INLINE_CARGO>;

/// TS `NpcMode` (npc/npc_component.ts), the modes the ai stage reaches.
/// Every other mode is refused at load and never set by a ported branch
/// (the branches that would set one panic instead).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NpcMode {
    Attack,
    Patrol,
    /// Leaving the system (travel stage only: the ai stage refuses the
    /// departure).
    Depart,
    // ---- ai2 stage (travel and dwell: also a stellar's defenders)
    Travel,
    Dwell,
    Flee,
    Board,
    Scan,
    Gate,
    Mine,
    Scoop,
}

impl NpcMode {
    pub fn as_str(self) -> &'static str {
        match self {
            NpcMode::Attack => "attack",
            NpcMode::Patrol => "patrol",
            NpcMode::Depart => "depart",
            NpcMode::Travel => "travel",
            NpcMode::Dwell => "dwell",
            NpcMode::Flee => "flee",
            NpcMode::Board => "board",
            NpcMode::Scan => "scan",
            NpcMode::Gate => "gate",
            NpcMode::Mine => "mine",
            NpcMode::Scoop => "scoop",
        }
    }
}

/// TS `NpcState` (`NpcComponent`), the fields the ai stage's AI 3 branch
/// reads or writes. Any other NpcState field present at genesis fails the
/// load (crate::systems::npc::parse_genesis).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Npc {
    /// TS takes any number, and the files hold it as 16 bits. One that is not 1 to 4 decides nothing (npc_decision.ts: its switches have no `default`).
    pub ai_type: i16,
    pub mode: Option<NpcMode>,
    pub waypoint: Option<[f64; 2]>,
    pub next_decision: Option<f64>,
    pub depart_at: Option<f64>,
    /// `departHeading` (travel stage: a ship that came out of a hypergate,
    /// npc_spawn_plugin.ts leaveFromGate).
    pub depart_heading: Option<f64>,
    pub aggressor: Option<Uuid>,
    pub aggressor_since: Option<f64>,
}

impl Npc {
    /// makeNpcShip's.
    pub fn new(ai_type: i16) -> Npc {
        Npc { ai_type, mode: None, waypoint: None, next_decision: None, depart_at: None, depart_heading: None, aggressor: None, aggressor_since: None }
    }
}

/// TS `OutfitsStateComponent`: Map outfit id -> {count}, in Map order.
/// (index into `Data::outfits`, count)
pub type Outfits = List<(u16, f64), INLINE_OUTFITS>;

/// TS `Stat` (nova core/stat.ts) as Shield/Armor hold it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stat {
    pub current: f64,
    pub recharge: f64,
    pub max: f64,
    pub min: f64,
}

/// TS `JamDecision.steer` (combat/jamming_plugin.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JamSteer {
    Track,
    FlyStraight,
    VeerAway,
    CircleClockwise,
    CircleCounterclockwise,
}

impl JamSteer {
    pub const ALL: [JamSteer; 5] = [JamSteer::Track, JamSteer::FlyStraight, JamSteer::VeerAway, JamSteer::CircleClockwise, JamSteer::CircleCounterclockwise];
    pub fn as_str(self) -> &'static str {
        match self {
            JamSteer::Track => "track",
            JamSteer::FlyStraight => "flyStraight",
            JamSteer::VeerAway => "veerAway",
            JamSteer::CircleClockwise => "circleClockwise",
            JamSteer::CircleCounterclockwise => "circleCounterclockwise",
        }
    }
}

/// All components an entity can have. `None` = the TS entity lacks it.
#[derive(Clone, Copy, Debug)]
pub struct Components {
    pub kind: Kind,
    /// TS `ShipComponent` ('Ship'): the shïp id, as an index into
    /// `Data::ship_ids`.
    pub ship: Option<u32>,
    pub movement: Option<MovementState>,
    pub physics: Option<MovementPhysics>,
    /// TS `CreateTime` ('ProjectileFireTime'): the time.time it was provided.
    pub create_time: Option<f64>,
    /// TS `AnimationComponent`, as an index into `Data::animations` (only its
    /// exit points are read). Ships only in the slice.
    pub animation: Option<u16>,
    /// TS `TargetComponent` ('TargetComponent'): Some(target) = present.
    pub target: Option<Option<Uuid>>,
    /// `World::ship_parts` slot (`ShipParts`: WeaponsState, WeaponsComponent,
    /// OutfitsState, Jamming, Npc; None = has none of them).
    pub parts: Option<Slot>,
    /// TS `ProjectileComponent` ('Projectile') + `ProjectileDataComponent`:
    /// the wëap, as an index into `Data::weapons`.
    pub projectile: Option<u16>,
    /// TS `SourceComponent` ('Source').
    pub source: Option<Uuid>,
    /// TS `OwnerComponent` ('Owner') `.owner`.
    pub owner: Option<Uuid>,
    /// TS `FiringGroupComponent` ('FiringGroup') `.group` (`.govt` is never
    /// set in the slice: no firer carries a GovtComponent).
    pub firing_group: Option<Uuid>,
    /// TS `GuidanceComponent` (always `Guidance.firstOrder` = 1 when present).
    pub guidance: bool,
    /// True when this projectile's wëap has `prox_radius > 0.0` (derived at
    /// fire so `KindIndex::prox_shots` skips non-prox shots).
    pub has_prox_fuse: bool,
    /// TS `JamDecisionComponent`.
    pub jam_decision: Option<JamSteer>,
    /// TS `ShieldComponent` ('Shield') / `ArmorComponent` ('Armor'):
    /// PD-vulnerable projectiles only in the slice.
    pub shield: Option<Stat>,
    pub armor: Option<Stat>,
    // ---- the combat stage
    /// TS `DisabledComponent`.
    pub disabled: Option<Disabled>,
    /// TS `ExplodingComponent` ('ShipExplodingComponent'): the death time.
    pub exploding: Option<f64>,
    /// TS `DeathAIComponent` (a marker: DeathAISystem deletes the ship on
    /// its DeathEvent).
    pub death_ai: bool,
    /// TS `HitboxHullComponent` / `HurtboxHullComponent` (hull + pose).
    pub hitbox: Option<Hull>,
    pub hurtbox: Option<Hull>,
    /// TS `CollisionVulnerabilityComponent` ('CollisionVulnurability')
    /// `.vulnerableTo` / `CollisionHitterComponent` `.hitTypes`.
    pub vulnerable_to: Option<TypeSet>,
    pub hit_types: Option<TypeSet>,
    /// The frame ranges of the entity's AnimationComponent, as hull posing
    /// reads them (ships: from genesis; projectiles: provided by
    /// ProjectileAnimationProvider on their second tick). For a projectile,
    /// `Some` = it has its AnimationComponent.
    pub anim_frames: Option<AnimFrames>,
    /// The hull template of the AnimationComponent's sprite sheet
    /// (HitboxProvider's hullFromAnimation), alongside `anim_frames`.
    pub anim_template: Option<u32>,
    // ---- the ai stage
    /// TS `GovtComponent` ('GovtComponent') `.id`, as an index into
    /// `Data::govts`. Ships only.
    pub govt: Option<u16>,
    /// TS `FiringGroup.govt` on a weapon entity (stampFiringGroup: the
    /// firer's govt), as an index into `Data::govts`.
    pub firing_group_govt: Option<u16>,
    // ---- group handles (crate::groups; one per side table)
    /// `World::ship_status` slot (`ShipStatus`).
    pub status: Option<Slot>,
    /// `World::projectile_extra` slot (`ProjectileExtra`).
    pub extra: Option<Slot>,
    /// `World::travel` slot (`TravelState`).
    pub travel: Option<Slot>,
    /// `World::world_entity` slot (`WorldEntityState`).
    pub world_entity: Option<Slot>,
    /// `World::npc_extra` slot (`NpcExtra`, ai2 stage).
    pub npc_extra: Option<Slot>,
    /// `World::escort` slot (`EscortState`, escorts stage). Reach it through
    /// `escorts::escort_of` / `escort_mut`.
    pub escort: Option<Slot>,
    // ---- player track
    /// `World::player` slot (`PlayerState`): `Some` = a player flies it (TS
    /// `has(ControlledBy)`).
    pub player: Option<Slot>,
    // ---- missions track
    /// `World::mission` slot (`MissionState`, missions stage). Reach it
    /// through `missions::mission_of`.
    pub mission: Option<Slot>,
    // ---- player-escorts track
    /// `World::fleet` slot (`FleetState`): a player's escort's marker, a
    /// player's payroll and orders (crate::systems::player_escorts).
    pub fleet: Option<Slot>,
}

impl Components {
    pub fn new(kind: Kind) -> Components {
        Components {
            kind, ship: None, movement: None, physics: None, create_time: None,
            animation: None, target: None, parts: None, projectile: None, source: None, owner: None,
            firing_group: None, guidance: false, has_prox_fuse: false, jam_decision: None,
            shield: None, armor: None, disabled: None, exploding: None, death_ai: false,
            hitbox: None, hurtbox: None, vulnerable_to: None, hit_types: None,
            anim_frames: None, anim_template: None,
            govt: None, firing_group_govt: None,
            status: None, extra: None, travel: None, world_entity: None, npc_extra: None, escort: None,
            player: None, fleet: None,
            mission: None,
        }
    }
}
