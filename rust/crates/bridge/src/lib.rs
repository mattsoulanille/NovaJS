//! The engine's side of the simulation -> display bridge. Once per presented frame it writes
//! what TS `DeltaFrameEncoder` (nova communication/simulation_frame.ts, with
//! `packProjectiles`) and the host's event queue produce, as a delta against
//! what it last sent, into flat buffers that
//! packages/nova/src/rust_engine/frame_decoder.ts turns
//! back into the same `SimulationFrame` object. rust/bench/README.md
//! "Bridge" has the survey, the checks and the numbers.
//!
//! What is sent, and when a component counts as changed, is the TS rule: every
//! serializer-registered component (in its codec-encoded form: the digest's
//! encoders, sim::digest::components, write exactly that), compared as JSON
//! would (-0 = 0, NaN = infinity); the `singleton` entity is left out; shots go
//! in the packed lane instead of the entity stream.
//!
//! How a change is found: each sent entity has a shadow of the typed state its
//! components are encoded from, per group. A group equal to its shadow is
//! skipped without encoding anything. Otherwise its components are encoded
//! onto the end of the message, compared with the encoding last sent, and
//! taken off again if they are equal.
//!
//! The encoder is not simulation state: it is outside snapshots, and after a
//! rollback the next frame is simply the difference to what the display has.
//!
//! # Message
//! `ops` (u32), `nums` (f64), `shots` (f32, the packed lane, stride 8) and the
//! strings first used in this message (decoder ids count up from 0).
//! ```text
//! ops:  [n entity records, n removed, n events, n shots, n missiles, n weapons, 1 if this encoder's first,
//!        weapon string ids.., entity records.., removed slots.., events..]
//! nums: [time, delta_s, delta_ms, frame, then each value where it is read]
//! entity record: slot << 2 | NAME | ADDED; changed | removed << 8;
//!   uuid (if ADDED); two name strings (if NAME; NONE = no name);
//!   changed components: index | form << 8 | flags << 16, then its payload;
//!   removed component indices
//! uuid: 0, string  |  prefix string + 1, n   ("nova:128:blast:" + 17)
//! ```

use sim::components::{Kind, MovementState, ShipParts, Stat, TurnTo};
use sim::data::Data;
use sim::digest::{components as dc, mission_name, name_parts, Sink, View};
use sim::groups::{FleetState, Group, NpcExtra, PlayerState, ShipStatus, TravelState, WorldEntityState};
use sim::outbox::{Out, Written, UNSEALED};
use sim::reused::{MissionText, NameNo, Number};
use sim::systems::escorts::EscortState;
use sim::systems::missions::MissionState;
use sim::systems::player::{aggression::Entry, hail::Haggle};
use sim::systems::reputation::Pilot;
use sim::world::{IdKind, Uuid, World};

pub const ADDED: u32 = 1;
pub const NAME: u32 = 2;
pub const NONE: u32 = u32::MAX;

// Component forms.
const F_TOKENS: u32 = 0;
const F_MOVEMENT: u32 = 1;
const F_STAT: u32 = 2;

// Token tags (low 4 bits; the payload is above them).
const T_OBJ: u32 = 0;
const T_END: u32 = 1;
const T_KEY: u32 = 2;
const T_NUM: u32 = 3;
const T_STR: u32 = 4;
const T_UUID: u32 = 5;
const T_TRUE: u32 = 6;
const T_FALSE: u32 = 7;
const T_NULL: u32 = 8;
const T_UNDEF: u32 = 9;
const T_ARR: u32 = 10;

/// The room's `Data`, for as long as it lasts: a string that `Wire::known` takes with it is one that lasts as long. (The
/// compiler may not take a shorter time for `'d`, or any string would do.)
#[derive(Clone, Copy)]
struct Room<'d>(&'d Data, std::marker::PhantomData<fn(&'d ()) -> &'d ()>);
impl<'d> Room<'d> {
    fn of(data: &'d Data) -> Room<'d> { Room(data, std::marker::PhantomData) }
}

/// A display holds fewer strings than this: it keeps them all, and an id has 28 bits. And the decoder (frame_decoder.ts, `KEY_STEP`) keeps the uuids
/// that the room gives under the number (their string's id + 1) * 2^32 + n, which is exact below 2^53 alone: past that two of them had one key, and one
/// entity was told as another. In recorded rooms with a few pilots it would take days to get here (a freeing tells the texts in use anew, some hundred).
const STRINGS: u32 = 1 << 21;
/// `KEY_STEP` there (test `the_decoder_can_tell_uuids_apart`).
const KEY_STEP: u64 = 1 << 32;
const _: () = assert!(STRINGS as u64 * KEY_STEP <= 1 << 53);

/// Strings by address: every string an encoder writes lives in `Data` or in
/// the binary (`Sink`'s lifetime says so, to the compiler, and `Room`'s for those that are written here), so its address names it until `Data::freed` changes.
#[derive(Default)]
struct Interner {
    /// (address, length, id + 1); open addressing, power-of-two size.
    table: Vec<(usize, usize, u32)>,
    /// How many addresses are in `table`.
    held: usize,
    n: u32,
    /// The strings interned since the last message began.
    fresh: Vec<(*const u8, usize)>,
    /// All of them by their text: one that lies in two places has one id, or what holds it would be told anew when only the place is another (a person who is one of the cast
    /// again). Those that were made for a message are in here alone.
    texts: std::collections::BTreeMap<String, u32>,
    /// What each id was sent as, to see that an address has the string it had.
    #[cfg(debug_assertions)]
    said: Vec<String>,
}

impl Interner {
    #[inline]
    fn id(&mut self, s: &str) -> u32 {
        let (p, l) = (if s.is_empty() { 0 } else { s.as_ptr() as usize }, s.len());
        if !self.table.is_empty() {
            let m = self.table.len() - 1;
            let mut i = Self::slot(p, l) & m;
            loop {
                let e = self.table[i];
                if e.0 == p && e.1 == l && e.2 != 0 {
                    #[cfg(debug_assertions)]
                    assert_eq!(self.said[e.2 as usize - 1], s, "bridge: another string at an address that was sent");
                    return e.2 - 1;
                }
                if e.2 == 0 {
                    break;
                }
                i = (i + 1) & m;
            }
        }
        self.add(s, p, l)
    }
    #[inline]
    fn slot(p: usize, l: usize) -> usize {
        ((p as u64 ^ (l as u64) << 40).wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 40) as usize
    }
    #[cold]
    #[inline(never)]
    fn add(&mut self, s: &str, p: usize, l: usize) -> u32 {
        if (self.held + 1) * 2 > self.table.len() {
            let old = std::mem::take(&mut self.table);
            self.table = vec![(0, 0, 0); (old.len() * 2).max(256)];
            for e in old {
                if e.2 != 0 {
                    self.put(e);
                }
            }
        }
        let id = match self.texts.get(s) {
            Some(&id) => id,
            None => {
                // (Told from where it lies: whoever reads the message sees then if it is gone, which the kept text would hide.)
                let id = self.tell(s);
                self.texts.insert(s.into(), id);
                id
            }
        };
        self.put((p, l, id + 1));
        self.held += 1;
        id
    }
    /// The next id is this string's.
    fn tell(&mut self, s: &str) -> u32 {
        self.fresh.push((s.as_ptr(), s.len()));
        #[cfg(debug_assertions)]
        self.said.push(s.into());
        self.n += 1;
        self.n - 1
    }
    /// The id of a string that may be gone after the call.
    #[cold]
    fn made(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.texts.get(s) {
            return id;
        }
        // (Told from where it is kept: the one of the caller may be gone.)
        let kept = String::from(s);
        let id = self.tell(&kept);
        self.texts.insert(kept, id);
        id
    }
    /// The strings of `Data` may be others now, at the same addresses. (Ids go on, so the decoder's table stays right.)
    fn forget(&mut self) {
        self.table.clear();
        self.held = 0;
        self.texts.clear();
    }
    fn put(&mut self, e: (usize, usize, u32)) {
        let m = self.table.len() - 1;
        let mut i = Self::slot(e.0, e.1) & m;
        while self.table[i].2 != 0 {
            i = (i + 1) & m;
        }
        self.table[i] = e;
    }
}

/// The message being written.
#[derive(Default)]
pub struct Wire {
    pub ops: Vec<u32>,
    pub nums: Vec<f64>,
    strings: Interner,
    /// "<instance>:<kind>:" per `IdKind`, by `kind_index`.
    prefixes: Vec<Option<String>>,
}

fn kind_index(k: IdKind) -> usize {
    match k {
        IdKind::Entity => 0,
        IdKind::Projectile => 1,
        IdKind::Beam => 2,
        IdKind::Blast => 3,
        IdKind::ShipExplosion => 4,
        IdKind::Other(x) => 5 + x.at(),
    }
}

impl Wire {
    /// The id of a string of the room's.
    #[inline]
    fn known<'d>(&mut self, _: Room<'d>, s: &'d str) -> u32 { self.strings.id(s) }
    fn uuid_words<'d>(&mut self, room: Room<'d>, u: Uuid) -> [u32; 2] {
        let data = room.0;
        match u.kind() {
            sim::world::UuidKind::Genesis(i) => [0, self.known(room, &data.genesis_names[i as usize])],
            sim::world::UuidKind::Named(i) => [0, self.known(room, &data.names[NameNo::of(i as usize)])],
            sim::world::UuidKind::Minted { kind, n } => {
                let k = kind_index(kind);
                if self.prefixes.len() <= k {
                    self.prefixes.resize(k + 1, None);
                }
                let p = self.prefixes[k].get_or_insert_with(|| {
                    let k = data.kind_str(kind);
                    if data.instance.is_empty() { format!("{k}:") } else { format!("{}:{k}:", data.instance) }
                });
                // (The encoder's own, until it forgets.)
                [self.strings.id(p) + 1, n]
            }
        }
    }
}

impl<'d> Sink<'d> for Wire {
    #[inline] fn obj(&mut self) { self.ops.push(T_OBJ); }
    #[inline] fn end(&mut self) { self.ops.push(T_END); }
    #[inline] fn key(&mut self, k: &str) { let i = self.strings.id(k); self.ops.push(T_KEY | i << 4); }
    #[inline] fn num(&mut self, n: f64) { self.ops.push(T_NUM); self.nums.push(n); }
    #[inline] fn str(&mut self, s: &str) { let i = self.strings.id(s); self.ops.push(T_STR | i << 4); }
    fn str_parts(&mut self, parts: &[&str]) { let i = self.strings.made(&parts.concat()); self.ops.push(T_STR | i << 4); }
    #[inline] fn boolean(&mut self, b: bool) { self.ops.push(if b { T_TRUE } else { T_FALSE }); }
    #[inline] fn null(&mut self) { self.ops.push(T_NULL); }
    #[inline] fn undef(&mut self) { self.ops.push(T_UNDEF); }
    #[inline] fn arr(&mut self, len: u32) { self.ops.push(T_ARR | len << 4); }
    #[inline] fn uuid(&mut self, data: &Data, u: Uuid) {
        let [a, b] = self.uuid_words(Room::of(data), u);
        self.ops.push(T_UUID | a << 4);
        self.ops.push(b);
    }
}

impl<'d> Written<'d> for Wire {
    fn key_made(&mut self, k: &str) { let i = self.strings.made(k); self.ops.push(T_KEY | i << 4); }
}

/// simulation_frame.ts `jsonNumEqual`.
#[inline]
fn num_eq(a: f64, b: f64) -> bool {
    a == b || (!a.is_finite() && !b.is_finite())
}
fn opt_eq(a: Option<f64>, b: Option<f64>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => num_eq(a, b),
        (None, None) => true,
        _ => false,
    }
}
/// simulation_frame.ts `movementStateMatchesEncoded`.
fn movement_eq(a: &MovementState, b: &MovementState) -> bool {
    num_eq(a.position.x(), b.position.x()) && num_eq(a.position.y(), b.position.y())
        && num_eq(a.velocity.x, b.velocity.x) && num_eq(a.velocity.y, b.velocity.y)
        && num_eq(a.rotation.angle, b.rotation.angle) && num_eq(a.turning, b.turning)
        && a.turn_back == b.turn_back && num_eq(a.accelerating, b.accelerating)
        && match (a.turn_to(), b.turn_to()) {
            (TurnTo::Angle(x), TurnTo::Angle(y)) => num_eq(x.angle, y.angle),
            (x, y) => x == y,
        }
        && opt_eq(a.target_speed(), b.target_speed()) && opt_eq(a.teleport_count(), b.teleport_count())
}
fn stat_eq(a: &Stat, b: &Stat) -> bool {
    num_eq(a.current, b.current) && num_eq(a.recharge, b.recharge) && num_eq(a.max, b.max) && num_eq(a.min, b.min)
}

/// The row's small fields that some registered component is encoded from, and what is made of several groups at once.
#[derive(Clone, Copy, PartialEq)]
struct Row {
    /// (Of the player's group, the fleet's, the escort's and the world entity's.)
    owned_by: Option<dc::OwnedBy>,
    /// (Of the mission's group, for the entity's name.)
    mission_name: Option<MissionText>,
    ship: Option<u32>,
    physics: Option<sim::components::MovementPhysics>,
    create_time: Option<f64>,
    animation: Option<u16>,
    animated: bool,
    target: Option<Option<Uuid>>,
    projectile: Option<u16>,
    source: Option<Uuid>,
    owner: Option<Uuid>,
    firing_group: Option<Uuid>,
    jam_decision: Option<sim::components::JamSteer>,
    disabled: Option<sim::components::Disabled>,
    death_ai: bool,
    govt: Option<u16>,
    firing_group_govt: Option<u16>,
}

impl Row {
    #[inline]
    fn of(v: &View) -> Row {
        let c = v.c.expect("a live entity");
        Row { owned_by: dc::owned_by(v), mission_name: mission_name(v), ship: c.ship, physics: c.physics, create_time: c.create_time, animation: c.animation,
            animated: c.anim_frames.is_some(), target: c.target, projectile: c.projectile, source: c.source,
            owner: c.owner, firing_group: c.firing_group, jam_decision: c.jam_decision, disabled: c.disabled,
            death_ai: c.death_ai, govt: c.govt, firing_group_govt: c.firing_group_govt }
    }
}

/// Which components a group's fields are encoded in. A component two groups
/// feed is in both. `every_component_has_a_group` checks that none is missing, `whatever_is_read_is_followed`
/// that each is in all of those that its encoder reads, and that it would notice each entry's lack: a new one needs a
/// change there that it alone tells of (bench/bridge/check.mjs compares the whole with the TS encoder).
const FROM_ROW: &[&str] = &["AnimationComponent", "DeathAIComponent", "DisabledComponent", "FiringGroup",
    "GovtComponent", "JamDecisionComponent", "MovementPhysics", "MultiplayerData", "Owner", "Projectile", "ProjectileData",
    "ProjectileFireTime", "Ship", "ShipData", "Source", "TargetComponent", "VulnerableToPD"];
const FROM_WEAPONS: &[&str] = &["WeaponsStateComponent"];
const FROM_OUTFITS: &[&str] = &["OutfitsStateComponent"];
const FROM_NPC: &[&str] = &["NpcComponent"];
const FROM_HOLD: &[&str] = &["Cargo", "Fuel", "JammingComponent"];
const FROM_STATUS: &[&str] = &["CloakActiveComponent", "DamageAttribution", "FoldState", "Ionization", "IonizationColorComponent",
    "IsIonizedComponent", "ShieldFlash", "VulnerableToPD"];
const FROM_EXTRA: &[&str] = &["BeamData", "BeamState", "ShotFamilyBudget", "TractorShot"];
const FROM_TRAVEL: &[&str] = &["ArrivalBrake", "Booty", "GateArrival", "HyperspaceArrival", "ImmuneToPlayer", "JumpSequence", "MercyHaggle", "PersComponent",
    "PlanetTargetComponent", "StellarDefender"];
const FROM_WORLD: &[&str] = &["AnimationComponent", "Asteroid", "AsteroidField", "Debris", "DefenseFleet",
    "NpcSpawner", "Planet", "PlanetData", "ReinforcementCall", "RoomRules", "RoomSpeed", "TumbleAnimation", "WormholeWindow"];
const FROM_NPC_EXTRA: &[&str] = &["AssistingComponent", "Boarded", "ChooseRandomTargetComponent",
    "DisabledComponent", "FollowComponent", "NpcComponent", "ShootAllWeaponsComponent", "SystemHoldComponent"];
const FROM_ESCORT: &[&str] = &["AnimationComponent", "BayFighterComponent", "CollectableEscort", "EscortCommand", "FormationComponent",
    "ReturnComponent", "ReturnWhenTargetRemoved"];
/// (Who has none of these is nobody's: `Shadow::flown`.)
const FROM_PLAYER: &[&str] = &["ActiveSecondaryWeapon", "AggressionComponent", "Autopilot", "Boarding", "BombFuses", "ControlledBy", "Credits",
    "DominatedStellars", "GameDate", "JumpRouteComponent", "JumpSequence", "NoRespawn", "PendingStellarSetStrings", "PlanetTargetComponent", "ReinforcementCalls",
    "SentHail", "StellarBribes", "StellarHaggle", "StrictPlay", "SystemVisit", "TurretAim"];
const FROM_PILOT: &[&str] = &["ActiveRanksComponent", "AggressionSuppressGovtsComponent", "CombatRating", "ContrabandScanned", "ControlBitsComponent",
    "CronStates", "PendingAutoAbortShips", "PendingMissionNotices", "PlayerNames", "ShipPaint", "StoredShips", "SystemLegalRecords"];
const FROM_FLEET: &[&str] = &["EscortIdentity", "EscortLanding", "EscortOrders", "EscortPayroll", "PlayerEscort"];
const FROM_MISSION: &[&str] = &["CarriedClock", "Credits", "MissionShipComponent", "Missions", "PendingMissionJump", "ShipOfferSpentComponent"];
const FROM_AGGRESSION: &[&str] = &["AggressionComponent"];
const FROM_HAGGLES: &[&str] = &["FuelHaggle", "MercyHaggle"];
#[cfg(test)]
const TYPED: &[&str] = &["Armor", "MovementState", "Shield"];

fn mask(names: &[&str]) -> u128 {
    names.iter().fold(0, |m, n| m | 1 << component(n))
}
fn component(name: &str) -> usize {
    dc::COMPONENTS.iter().position(|c| *c == name).unwrap_or_else(|| panic!("bridge: no component {name}"))
}

struct Masks {
    row: u128, weapons: u128, outfits: u128, npc: u128, hold: u128, status: u128, extra: u128, travel: u128,
    world: u128, npc_extra: u128, escort: u128, player: u128, pilot: u128, fleet: u128, mission: u128, aggression: u128, haggles: u128,
    movement: u32, shield: u32, armor: u32,
}

impl Masks {
    /// Every component that is encoded from a group.
    fn encoded(&self) -> u128 {
        let Masks { row, weapons, outfits, npc, hold, status, extra, travel, world, npc_extra, escort,
            player, pilot, fleet, mission, aggression, haggles, movement: _, shield: _, armor: _ } = self;
        row | weapons | outfits | npc | hold | status | extra | travel | world | npc_extra | escort
            | player | pilot | fleet | mission | aggression | haggles
    }
}

/// The encoding of one component as last sent.
struct Sent {
    ops: Vec<u32>,
    nums: Vec<f64>,
}

/// What the display holds of one entity.
struct Shadow {
    uuid: Uuid,
    /// The components it has (bits of `COMPONENTS`).
    present: u128,
    name: [u32; 2],
    /// Which of the groups below the entity had (one bit each).
    held: u16,
    movement: Option<MovementState>,
    shield: Option<Stat>,
    armor: Option<Stat>,
    row: Row,
    /// (Its lists: which are there. What is in them comes next.)
    parts: ShipParts,
    weapons: Vec<sim::components::WeaponSlot>,
    outfits: Vec<(u16, f64)>,
    cargo: Vec<(sim::reused::CargoKey, f64)>,
    status: ShipStatus,
    extra: sim::groups::ProjectileExtra,
    travel: TravelState,
    world: WorldEntityState,
    world_lists: sim::spill::WorldEntitySpill,
    npc_extra: NpcExtra,
    escort: EscortState,
    /// What `haggles` has of it.
    haggles: Vec<Haggle>,
    flown: Option<Box<Flown>>,
    sent: Vec<(u8, Sent)>,
}

/// Of a shadow what only the ships of players, their fleets and missions have, once it had any.
struct Flown {
    player: PlayerState,
    player_lists: sim::spill::PlayerSpill,
    fleet: FleetState,
    fleet_lists: sim::spill::FleetSpill,
    mission: MissionState,
    mission_lists: sim::spill::MissionSpill,
    pilot: Option<Pilot>,
    aggression: Vec<Entry>,
}

impl Flown {
    fn new() -> Flown {
        Flown { player: PlayerState::EMPTY, player_lists: sim::spill::PlayerSpill::default(), fleet: FleetState::EMPTY, fleet_lists: sim::spill::FleetSpill::default(),
            mission: MissionState::EMPTY, mission_lists: sim::spill::MissionSpill::default(), pilot: None, aggression: Vec::new() }
    }
}

/// Makes `shown` those of `now`; whether anything changed.
fn follow_list<'a, T: Copy + PartialEq + 'a>(now: impl Iterator<Item = &'a T> + Clone, shown: &mut Vec<T>) -> bool {
    if now.clone().eq(shown.iter()) {
        return false;
    }
    shown.clear();
    shown.extend(now);
    true
}

/// Makes `shown` what the entity's group is now, if it has it (`held`: whether it had). Whether
/// anything changed.
fn follow<G: Group>(v: &View, now: Option<&G>, bit: u16, held: &mut u16, shown: &mut G, lists: &mut G::Pool) -> bool {
    match now {
        Some(g) => {
            *held |= bit;
            let same = g.equal(v.pools::<G>(), shown, lists);
            if !same {
                shown.release(lists);
                *shown = g.dup(v.pools::<G>(), lists);
            }
            !same
        }
        None if *held & bit != 0 => {
            *held &= !bit;
            shown.release(lists);
            *shown = G::EMPTY;
            true
        }
        None => false,
    }
}

pub struct Encoder {
    /// It has written a message: the display goes on from there.
    begun: bool,
    pub wire: Wire,
    pub shots: Vec<f32>,
    /// The new strings of this message: (address, length) pairs.
    pub fresh: Vec<(*const u8, usize)>,
    encoders: [fn(&View, &mut Wire) -> bool; dc::COMPONENTS.len()],
    masks: Masks,
    shadows: Vec<Box<Shadow>>,
    free: Vec<u32>,
    /// The slots in use, in the order of the last frame's entities.
    order: Vec<u32>,
    next_order: Vec<u32>,
    /// Slots of `order` passed over without a match so far this frame.
    skipped: Vec<u32>,
    weapon_index: Vec<u32>,
    weapons: Vec<u32>,
    /// `Data::freed`, as of the last message.
    freed: u64,
}

impl Default for Encoder {
    fn default() -> Self { Self::new() }
}

impl Encoder {
    pub fn new() -> Encoder {
        Encoder {
            begun: false, wire: Wire::default(), shots: Vec::new(), fresh: Vec::new(), encoders: dc::encoders::<Wire>(),
            masks: Masks { row: mask(FROM_ROW), weapons: mask(FROM_WEAPONS), outfits: mask(FROM_OUTFITS),
                npc: mask(FROM_NPC), hold: mask(FROM_HOLD), status: mask(FROM_STATUS), extra: mask(FROM_EXTRA),
                travel: mask(FROM_TRAVEL), world: mask(FROM_WORLD), npc_extra: mask(FROM_NPC_EXTRA),
                escort: mask(FROM_ESCORT), player: mask(FROM_PLAYER), pilot: mask(FROM_PILOT), fleet: mask(FROM_FLEET),
                mission: mask(FROM_MISSION), aggression: mask(FROM_AGGRESSION), haggles: mask(FROM_HAGGLES), movement: component("MovementState") as u32,
                shield: component("Shield") as u32, armor: component("Armor") as u32 },
            shadows: Vec::new(), free: Vec::new(), order: Vec::new(), next_order: Vec::new(), skipped: Vec::new(),
            weapon_index: Vec::new(), weapons: Vec::new(), freed: 0,
        }
    }

    /// Whether the display would hold too many strings with the message just written, or before the next: no more messages then, nor that one,
    /// but a new encoder and a display that starts over.
    pub fn full(&self) -> bool { self.wire.strings.n >= STRINGS }

    /// Writes the next frame's message, and empties `w`'s outbox into it.
    pub fn encode(&mut self, w: &mut World, data: &Data) {
        self.wire.ops.clear();
        self.wire.nums.clear();
        self.wire.ops.extend_from_slice(&[0; 7]);
        let t = &w.time;
        self.wire.nums.extend_from_slice(&[t.time, t.delta_s, t.delta_ms, t.frame]);
        // A string that is gone may have another in its place, and a number another meaning.
        let anew = std::mem::replace(&mut self.freed, data.freed()) != data.freed();
        if anew {
            self.wire.strings.forget();
            self.wire.prefixes.clear();
        }
        let room = Room::of(data);
        let missiles = self.shots(w, room);
        let (records, removed) = self.entities(w, room, anew);
        let events = self.events(w, room);
        let n_shots = (self.shots.len() / 8) as u32;
        let first = !std::mem::replace(&mut self.begun, true);
        self.wire.ops[..7].copy_from_slice(&[records, removed, events, n_shots, missiles, self.weapons.len() as u32, first as u32]);
        self.fresh.clear();
        std::mem::swap(&mut self.fresh, &mut self.wire.strings.fresh);
    }

    /// The packed projectile lane (packed_render_frame.ts).
    fn shots<'d>(&mut self, w: &World, room: Room<'d>) -> u32 {
        let data = room.0;
        self.shots.clear();
        self.shots.reserve(w.kinds.shots.len() * 8);
        self.weapon_index.clear();
        self.weapon_index.resize(data.weapons.len(), NONE);
        self.weapons.clear();
        let mut missiles = 0;
        let now = w.time.time;
        for &i in &w.kinds.shots {
            let e = &w.entities[i as usize];
            let (Some(weapon), Some(m)) = (e.c.projectile, &e.c.movement) else { continue };
            let k = &mut self.weapon_index[weapon as usize];
            if *k == NONE {
                *k = self.weapons.len() as u32;
                self.weapons.push(weapon as u32);
            }
            let sim::world::UuidKind::Minted { n, .. } = e.uuid.kind() else { panic!("bridge: a shot with a fixed uuid") };
            self.shots.extend_from_slice(&[m.position.x() as f32, m.position.y() as f32,
                m.velocity.x as f32, m.velocity.y as f32, m.rotation.angle as f32,
                e.c.create_time.map_or(0.0, |t| now - t) as f32, *k as f32,
                // projectileIdKey
                ((n & 0x7f_ffff) + 1) as f32]);
            if data.weapons[weapon as usize].prox_radius > 0.0 {
                missiles += 1;
            }
        }
        for &x in &self.weapons {
            let s = self.wire.known(room, &data.weapons[x as usize].id);
            self.wire.ops.push(s);
        }
        missiles
    }

    /// Every entity but the shots, the singleton and the ships that are still in hyperspace, in world order.
    fn entities<'d>(&mut self, w: &World, room: Room<'d>, anew: bool) -> (u32, u32) {
        let mut records = 0;
        let mut at = 0; // into `order`
        self.next_order.clear();
        self.skipped.clear();
        // (All lists that no other is a part of, but the shots.)
        let mut lists = [&w.kinds.ships[..], &w.kinds.beams, &w.kinds.rest];
        let mut untold = 0;
        while let Some(l) = lists.iter_mut().filter(|l| !l.is_empty()).min_by_key(|l| l[0]) {
            let k = l[0];
            *l = &l[1..];
            let e = &w.entities[k as usize];
            // (The TS skips the uuid "singleton"; it alone carries the marker.)
            if e.c.kind == Kind::Removed || (e.c.kind == Kind::World
                && w.group::<WorldEntityState>(&e.c).is_some_and(|g| g.singleton.is_some())) {
                untold += (e.c.kind != Kind::Removed) as usize;
                continue;
            }
            let v = View { uuid: Some(e.uuid), ..View::entity(w, room.0, &e.c) };
            // (A mission's ship that has not arrived has no MovementState: a display would draw it at the origin, list it and beep for it. So the TS too.)
            if v.mission.is_some_and(|m| m.jump.is_some()) {
                untold += 1;
                continue;
            }
            let slot = self.find(e.uuid, &mut at);
            let (slot, added) = match slot {
                Some(s) => (s, false),
                None => (self.alloc(e.uuid, &v), true),
            };
            self.next_order.push(slot);
            if self.entity(&v, room, slot, added, anew) {
                records += 1;
            }
        }
        debug_assert_eq!(self.next_order.len() + untold, w.entities.iter().filter(|e| !matches!(e.c.kind, Kind::Removed | Kind::Projectile)).count(),
            "bridge: an entity is in none of the lists");
        let gone = self.skipped.len() + self.order.len() - at;
        for k in 0..gone {
            let s = if k < self.skipped.len() { self.skipped[k] } else { self.order[at + k - self.skipped.len()] };
            self.wire.ops.push(s);
            self.free.push(s);
        }
        std::mem::swap(&mut self.order, &mut self.next_order);
        (records, gone as u32)
    }

    /// The slot of `u`, if it was in the last frame. Entities keep their
    /// order, so it is nearly always the next one; a removal is passed over,
    /// and a rollback that re-inserted some is searched.
    #[inline]
    fn find(&mut self, u: Uuid, at: &mut usize) -> Option<u32> {
        if let Some(&s) = self.order.get(*at) {
            if self.shadows[s as usize].uuid == u {
                *at += 1;
                return Some(s);
            }
        }
        self.search(u, at)
    }
    #[inline(never)]
    fn search(&mut self, u: Uuid, at: &mut usize) -> Option<u32> {
        if let Some(k) = self.skipped.iter().position(|&s| self.shadows[s as usize].uuid == u) {
            return Some(self.skipped.remove(k));
        }
        let k = self.order[*at..].iter().position(|&s| self.shadows[s as usize].uuid == u)?;
        self.skipped.extend_from_slice(&self.order[*at..*at + k]);
        *at += k + 1;
        Some(self.order[*at - 1])
    }

    fn alloc(&mut self, uuid: Uuid, v: &View) -> u32 {
        let s = Shadow { uuid, present: 0, name: [NONE; 2], held: 0, movement: None, shield: None, armor: None, row: Row::of(v),
            parts: ShipParts::EMPTY, weapons: Vec::new(), outfits: Vec::new(), cargo: Vec::new(), status: ShipStatus::EMPTY, extra: Group::EMPTY, travel: TravelState::EMPTY,
            world: WorldEntityState::EMPTY, world_lists: Default::default(), npc_extra: NpcExtra::EMPTY, escort: EscortState::EMPTY,
            haggles: Vec::new(), flown: None, sent: Vec::new() };
        match self.free.pop() {
            Some(k) => { *self.shadows[k as usize] = s; k }
            None => { self.shadows.push(Box::new(s)); self.shadows.len() as u32 - 1 }
        }
    }

    /// Writes the entity's record; false (and nothing written) if nothing of
    /// it changed. `anew`: numbers in the shadow say nothing, so each component is encoded.
    fn entity<'d>(&mut self, v: &View<'_, 'd>, room: Room<'d>, slot: u32, added: bool, anew: bool) -> bool {
        let Encoder { wire, shadows, encoders, masks, .. } = self;
        let sh = &mut *shadows[slot as usize];
        let c = v.c.expect("a live entity");
        let start = wire.ops.len();
        wire.ops.push(slot << 2 | added as u32);
        wire.ops.push(0);
        if added {
            let u = wire.uuid_words(room, sh.uuid);
            wire.ops.extend_from_slice(&u);
        }
        // Which components may have changed.
        let mut dirty = if anew { masks.encoded() } else { 0u128 };
        let row = Row::of(v);
        if added || row != sh.row {
            sh.row = row;
            dirty |= masks.row;
        }
        // (A rollback can leave an entity without a group the display knows.)
        let none = ShipParts::EMPTY;
        let parts = v.parts.or(if sh.parts.is_empty() { None } else { Some(&none) });
        if let Some(p) = parts {
            let q = &mut sh.parts;
            use sim::components::{Cargo, Outfits, WeaponsState};
            let there = p.state_in(v.spill);
            if there != q.weapons_state.as_ref().map(|_| &sh.weapons[..]) {
                q.weapons_state = there.map(|_| WeaponsState::EMPTY);
                sh.weapons.clear();
                sh.weapons.extend_from_slice(there.unwrap_or(&[]));
                dirty |= masks.weapons;
            }
            let there = p.outfits_in(v.spill);
            if there != q.outfits.as_ref().map(|_| &sh.outfits[..]) {
                q.outfits = there.map(|_| Outfits::EMPTY);
                sh.outfits.clear();
                sh.outfits.extend_from_slice(there.unwrap_or(&[]));
                dirty |= masks.outfits;
            }
            if p.npc != q.npc {
                q.npc = p.npc;
                dirty |= masks.npc;
            }
            let there = p.cargo_in(v.spill);
            if p.jamming != q.jamming || p.fuel != q.fuel || there != q.cargo.as_ref().map(|_| &sh.cargo[..]) {
                (q.jamming, q.fuel, q.cargo) = (p.jamming, p.fuel, there.map(|_| Cargo::EMPTY));
                sh.cargo.clear();
                sh.cargo.extend_from_slice(there.unwrap_or(&[]));
                dirty |= masks.hold;
            }
        }
        macro_rules! group {
            ($bit:expr, $g:ident, $f:ident, $m:ident, $lists:expr) => {
                if follow(v, v.$g, $bit, &mut sh.held, &mut sh.$f, $lists) {
                    dirty |= masks.$m;
                }
            };
        }
        group!(1, status, status, status, &mut ());
        group!(2, extra, extra, extra, &mut ());
        group!(4, travel, travel, travel, &mut ());
        group!(8, world_entity, world, world, &mut sh.world_lists);
        group!(16, npc_extra, npc_extra, npc_extra, &mut ());
        group!(32, escort, escort, escort, &mut ());
        if follow_list(v.haggles.iter().filter(|h| Some(h.ship) == v.uuid), &mut sh.haggles) {
            dirty |= masks.haggles;
        }
        if v.player.is_some() || v.fleet.is_some() || v.mission.is_some() || sh.flown.is_some() {
            let f = sh.flown.get_or_insert_with(|| Box::new(Flown::new()));
            if follow(v, v.player, 64, &mut sh.held, &mut f.player, &mut f.player_lists) {
                dirty |= masks.player;
            }
            if follow(v, v.fleet, 128, &mut sh.held, &mut f.fleet, &mut f.fleet_lists) {
                dirty |= masks.fleet;
            }
            if follow(v, v.mission, 256, &mut sh.held, &mut f.mission, &mut f.mission_lists) {
                dirty |= masks.mission;
            }
            // (Only who flies a ship has these.)
            let pilot = v.player.and_then(|_| v.pilots.iter().find(|p| Some(p.uuid) == v.uuid));
            if pilot != f.pilot.as_ref() {
                f.pilot = pilot.cloned();
                dirty |= masks.pilot;
            }
            if follow_list(v.aggression.iter().filter(|a| v.player.is_some() && Some(a.victim) == v.uuid), &mut f.aggression) {
                dirty |= masks.aggression;
            }
        }

        let mut n_changed = 0u32;
        let mut gone = 0u128;
        // The entity's name depends on its row (which has what its mission calls it), përs and bay state.
        if added || dirty & (masks.row | masks.travel | masks.escort | masks.world | masks.extra) != 0 {
            let name = match name_parts(v) {
                Some([a, b]) => [wire.known(room, a), wire.known(room, b)],
                None => [NONE; 2],
            };
            if added || name != sh.name {
                sh.name = name;
                wire.ops[start] |= NAME;
                wire.ops.extend_from_slice(&name);
            }
        }
        // The three components nearly every record is about.
        match (&c.movement, &sh.movement) {
            (Some(m), old) => if anew || !old.as_ref().is_some_and(|o| o == m || movement_eq(o, m)) {
                sh.movement = Some(*m);
                sh.present |= 1 << masks.movement;
                movement(wire, room, masks.movement, m);
                n_changed += 1;
            },
            (None, Some(_)) => { sh.movement = None; gone |= 1 << masks.movement; }
            (None, None) => {}
        }
        for (now, old, id) in [(&c.shield, &mut sh.shield, masks.shield), (&c.armor, &mut sh.armor, masks.armor)] {
            match (now, &old) {
                (Some(s), o) => if !o.as_ref().is_some_and(|o| stat_eq(o, s)) {
                    *old = Some(*s);
                    sh.present |= 1 << id;
                    wire.ops.push(id | F_STAT << 8);
                    wire.nums.extend_from_slice(&[s.current, s.max, s.min, s.recharge]);
                    n_changed += 1;
                },
                (None, Some(_)) => { *old = None; gone |= 1 << id; }
                (None, None) => {}
            }
        }
        while dirty != 0 {
            let k = dirty.trailing_zeros();
            dirty &= dirty - 1;
            let (ops0, nums0) = (wire.ops.len(), wire.nums.len());
            wire.ops.push(k | F_TOKENS << 8);
            if !encoders[k as usize](v, wire) {
                wire.ops.truncate(ops0);
                if sh.present >> k & 1 != 0 {
                    gone |= 1 << k;
                }
                continue;
            }
            let (ops, nums) = (&wire.ops[ops0 + 1..], &wire.nums[nums0..]);
            let i = sh.sent.iter().position(|s| s.0 == k as u8).unwrap_or_else(|| {
                sh.sent.push((k as u8, Sent { ops: Vec::new(), nums: Vec::new() }));
                sh.sent.len() - 1
            });
            let sent = &mut sh.sent[i].1;
            if sh.present >> k & 1 != 0 && *ops == *sent.ops && nums.len() == sent.nums.len()
                && nums.iter().zip(&sent.nums).all(|(a, b)| num_eq(*a, *b)) {
                wire.ops.truncate(ops0);
                wire.nums.truncate(nums0);
                continue;
            }
            sent.ops.clear();
            sent.ops.extend_from_slice(ops);
            sent.nums.clear();
            sent.nums.extend_from_slice(nums);
            sh.present |= 1 << k;
            n_changed += 1;
        }
        sh.present &= !gone;
        if n_changed == 0 && gone == 0 && wire.ops[start] & (ADDED | NAME) == 0 {
            wire.ops.truncate(start);
            return false;
        }
        wire.ops[start + 1] = n_changed | gone.count_ones() << 8;
        while gone != 0 {
            wire.ops.push(gone.trailing_zeros());
            gone &= gone - 1;
        }
        true
    }

    /// The forwarded events since the last frame (sim::outbox), in the order of their emission:
    /// `[kind | has other << 8, tick, uuid | weapon string, other uuid?]`, or of any but those four
    /// `[4 | for somebody << 8, tick, name, (how many, their uuids)?]` and its data as tokens. A tick of `NONE`: emitted since the last one.
    fn events<'d>(&mut self, w: &mut World, room: Room<'d>) -> u32 {
        let wire = &mut self.wire;
        let events = &mut w.outbox.out;
        let n = events.len() as u32;
        for (tick, e) in events.iter() {
            let tick = if *tick == UNSEALED { NONE } else { *tick as u32 };
            match e {
                Out::Told(t) => {
                    let name = wire.strings.id(t.name);
                    wire.ops.extend_from_slice(&[4 | (t.to.is_some() as u32) << 8, tick, name]);
                    if let Some(to) = &t.to {
                        wire.ops.push(to.len() as u32);
                        for &u in to {
                            let u = wire.uuid_words(room, u);
                            wire.ops.extend_from_slice(&u);
                        }
                    }
                    t.data.replay(room.0, wire);
                }
                Out::ZeroArmor { target, time } | Out::Death { target, time } => {
                    let u = wire.uuid_words(room, *target);
                    let kind = matches!(e, Out::Death { .. }) as u32;
                    wire.ops.extend_from_slice(&[kind, tick, u[0], u[1]]);
                    wire.nums.extend_from_slice(&[time.time, time.delta_s, time.delta_ms, time.frame]);
                }
                Out::Explode { position, weapon, .. } | Out::Collision { position, weapon, .. } => {
                    let (kind, other) = match e {
                        Out::Collision { other, .. } => (3, Some(*other)),
                        Out::Explode { other, .. } => (2, *other),
                        _ => unreachable!(),
                    };
                    let s = wire.known(room, &room.0.weapons[*weapon as usize].id);
                    wire.ops.extend_from_slice(&[kind | (other.is_some() as u32) << 8, tick, s]);
                    if let Some(o) = other {
                        let u = wire.uuid_words(room, o);
                        wire.ops.extend_from_slice(&u);
                    }
                    wire.nums.extend_from_slice(&[position.x(), position.y()]);
                }
            }
        }
        events.clear();
        n
    }

    /// The uuids of what the display has: they keep their numbers (sim::unused::free).
    pub fn shown(&self) -> Vec<Uuid> {
        self.order.iter().map(|&s| self.shadows[s as usize].uuid).collect()
    }

    /// Bytes of the message (what crosses the thread boundary), strings aside.
    pub fn bytes(&self) -> usize {
        self.wire.ops.len() * 4 + self.wire.nums.len() * 8 + self.shots.len() * 4
    }
}

/// `[index | form << 8 | flags << 16]`, flags: turnBack, turnTo (2 bits: 0
/// absent, 1 null, 2 angle, 3 uuid), targetSpeed, teleportCount.
#[inline]
fn movement(wire: &mut Wire, room: Room, id: u32, m: &MovementState) {
    let tt = m.turn_to();
    let ts = m.target_speed();
    let tc = m.teleport_count();
    let to = match tt { TurnTo::Absent => 0, TurnTo::Null => 1, TurnTo::Angle(_) => 2, TurnTo::Target(_) => 3 };
    let flags = m.turn_back as u32 | to << 1 | (ts.is_some() as u32) << 3
        | (tc.is_some() as u32) << 4;
    wire.ops.push(id | F_MOVEMENT << 8 | flags << 16);
    wire.nums.extend_from_slice(&[m.position.x(), m.position.y(), m.velocity.x, m.velocity.y, m.rotation.angle,
        m.turning, m.accelerating]);
    match tt {
        TurnTo::Angle(a) => wire.nums.push(a.angle),
        TurnTo::Target(u) => {
            let u = wire.uuid_words(room, u);
            wire.ops.extend_from_slice(&u);
        }
        _ => {}
    }
    wire.nums.extend(ts);
    wire.nums.extend(tc);
}

#[cfg(test)]
#[path = "../../sim/tests/fixture/mod.rs"]
mod fixture;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;

    #[test]
    fn every_component_has_a_group() {
        let all = [FROM_ROW, FROM_WEAPONS, FROM_OUTFITS, FROM_NPC, FROM_HOLD, FROM_STATUS, FROM_EXTRA, FROM_TRAVEL,
            FROM_WORLD, FROM_NPC_EXTRA, FROM_ESCORT, FROM_PLAYER, FROM_PILOT, FROM_FLEET, FROM_MISSION, FROM_AGGRESSION, FROM_HAGGLES, TYPED].iter().fold(0, |m, g| m | mask(g));
        for (i, c) in dc::COMPONENTS.iter().enumerate() {
            assert!(all >> i & 1 != 0, "{c} is in no bridge group: say which state it is encoded from");
        }
    }

    /// A mission's ship that is still in hyperspace is not told before the tick on which it arrives, and everything else is, at once.
    #[test]
    fn a_ship_in_hyperspace_is_told_when_it_arrives() {
        let (mut waited, mut came) = (0, 0);
        for g in fixture::everything() {
            let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
            let log = g.inputs["records"].is_array().then(|| sim::inputs::InputLog::from_json(&g.inputs.to_string(), &mut s.data).unwrap());
            let (mut e, mut waiting) = (Encoder::new(), Vec::new());
            for t in 0..=log.as_ref().map_or(60, |l| l.frames.len().min(300)) {
                if t > 0 {
                    if let Some(l) = &log { l.apply(&mut s.world, &s.data, t - 1).unwrap(); }
                    sim::step_raw(&mut s.world, &s.data);
                }
                e.encode(&mut s.world, &s.data);
                let w = &s.world;
                for x in w.entities.iter().filter(|x| !matches!(x.c.kind, Kind::Removed | Kind::Projectile | Kind::World)) {
                    let told = e.order.iter().any(|&k| e.shadows[k as usize].uuid == x.uuid);
                    let jumps = View::entity(w, &s.data, &x.c).mission.is_some_and(|m| m.jump.is_some());
                    assert_eq!(told, !jumps, "{}: tick {t}: {}", g.name, s.data.format_uuid(x.uuid));
                    let before = waiting.iter().position(|&u| u == x.uuid);
                    if jumps && before.is_none() {
                        waiting.push(x.uuid);
                        waited += 1;
                    } else if let (false, Some(k)) = (jumps, before) {
                        waiting.swap_remove(k);
                        came += 1;
                    }
                }
            }
        }
        assert!(waited > 0 && came > 0, "{waited} waited, {came} came");
    }

    /// Every component of every thing in the fixture's rooms, told before and after one of the groups that its encoder could read has come, gone or become
    /// another's: what the display holds then must be what one that starts now is told. That it is not would show in play only until this peer frees
    /// something, for then all is encoded anew.
    #[test]
    fn whatever_is_read_is_followed() {
        use sim::components::Components;
        let mut all = Changes::default();
        for g in fixture::everything() {
            let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
            let log = g.inputs["records"].is_array().then(|| sim::inputs::InputLog::from_json(&g.inputs.to_string(), &mut s.data).unwrap());
            // (And one display that follows the room itself, in which only a part of a group changes. Nothing is freed here, so nothing is encoded anew.)
            let mut follower = Encoder::new();
            follower.encode(&mut s.world, &s.data);
            let ticks = log.as_ref().map_or(60, |l| l.frames.len().min(600));
            for t in 0..=ticks {
                if t > 0 {
                    if let Some(l) = &log { l.apply(&mut s.world, &s.data, t - 1).unwrap(); }
                    sim::step_raw(&mut s.world, &s.data);
                    follower.encode(&mut s.world, &s.data);
                }
                if t % 60 != 0 {
                    continue;
                }
                let (w, room) = (&s.world, Room::of(&s.data));
                for told in follower.order.clone() {
                    let u = follower.shadows[told as usize].uuid;
                    let v = View { uuid: Some(u), ..View::entity(w, &s.data, &w.entities[w.index_of(u).expect("in the room")].c) };
                    let fresh = follower.alloc(u, &v);
                    follower.entity(&v, room, fresh, true, false);
                    for what in unlike(&follower, told, fresh) {
                        all.wrong.entry((what.into(), "the room itself")).or_insert_with(|| g.name.clone());
                    }
                    follower.free.push(fresh);
                }
                let views: Vec<View> = w.entities.iter().filter(|e| e.c.kind != Kind::Removed).map(|e| View { uuid: Some(e.uuid), ..View::entity(w, &s.data, &e.c) }).collect();
                let blank: Vec<Components> = views.iter().map(|v| only_row(v.c.unwrap())).collect();
                let mut e = [Encoder::new(), probe()];
                for (i, v) in views.iter().enumerate() {
                    let kind = v.c.unwrap().kind;
                    let other = |has: &dyn Fn(&View) -> bool| views.iter().enumerate().filter(|(k, o)| *k != i && o.c.unwrap().kind == kind && has(o)).map(|(_, o)| *o).last();
                    let mut others: Vec<(&str, View)> = vec![("components", View { c: Some(&blank[i]), ..*v })];
                    macro_rules! group {
                        ($($g:ident),*) => { $(
                            // (Without its own state a blast or a beam is none.)
                            if v.$g.is_some() && !(stringify!($g) == "extra" && matches!(kind, Kind::Blast | Kind::Beam)) {
                                others.push((stringify!($g), View { $g: None, ..*v }));
                            }
                            if let Some(o) = other(&|o| o.$g.is_some()) {
                                others.push((stringify!($g), View { $g: o.$g, ..*v }));
                            }
                        )* };
                    }
                    group!(parts, status, extra, travel, world_entity, npc_extra, escort, player, fleet, mission);
                    if let Some(o) = other(&|_| true) {
                        others.push(("row", View { c: o.c, ..*v }));
                        others.push(("world's lists", View { aggression: &[], haggles: &[], pilots: &[], uuid: o.uuid, ..*v }));
                    }
                    for (group, o) in others {
                        for (from, to) in [(v, &o), (&o, v)] {
                            all.one(&mut e, from, to, room, (group, &g.name));
                        }
                    }
                }
            }
        }
        let unseen: Vec<_> = dc::COMPONENTS.iter().enumerate().filter(|(k, _)| !all.seen >> k & 1 != 0).map(|(_, c)| *c).collect();
        // (These are in scenes alone, which check.mjs plays against TS's own encoder with a display that follows: none may be here that a room has.)
        let elsewhere = ["AssistingComponent", "CarriedClock", "CollectableEscort", "CronStates", "Debris", "EscortOrders", "GateArrival", "HyperspaceArrival", "MercyHaggle",
            "PendingAutoAbortShips", "ReturnComponent", "RoomSpeed", "ShipPaint", "StoredShips", "WormholeWindow"];
        assert_eq!(unseen, elsewhere, "in no room of the fixture");
        by_hand(&mut all);
        assert!(all.wrong.is_empty(), "what an encoder reads and no mask follows (component, group, scene): {:?}", all.wrong);
        // (Each entry is the only one that tells of some change here. So the test above would fail without it.)
        let idle: Vec<_> = LISTS.iter().flat_map(|(n, _, l)| l.iter().map(move |c| (*n, *c))).chain(NAMED.map(|n| (n, "its name"))).filter(|x| !all.needed.contains(x)).collect();
        assert!(idle.is_empty(), "nothing here would notice the lack of these (list, component): {idle:?}");
    }

    /// What the changes that were tried have shown.
    #[derive(Default)]
    struct Changes {
        /// The components that anything had.
        seen: u128,
        /// (component, group) -> the scene in which the display was not told.
        wrong: std::collections::BTreeMap<(String, &'static str), String>,
        /// (list, component): the change was told by that list alone.
        needed: std::collections::BTreeSet<(&'static str, &'static str)>,
    }
    impl Changes {
        /// `from` is told, then becomes `to`: does the display have what one that starts then has? `e`: an encoder and a `probe`.
        fn one<'d>(&mut self, e: &mut [Encoder; 2], from: &View<'_, 'd>, to: &View<'_, 'd>, room: Room<'d>, (group, scene): (&'static str, &str)) {
            let [e, p] = e;
            let told = e.alloc(Uuid::Genesis(0), from);
            e.entity(from, room, told, true, false);
            e.entity(to, room, told, false, false);
            let fresh = e.alloc(Uuid::Genesis(0), to);
            e.entity(to, room, fresh, true, false);
            self.seen |= e.shadows[fresh as usize].present;
            for what in unlike(e, told, fresh) {
                self.wrong.entry((what.into(), group)).or_insert_with(|| scene.into());
            }
            let first = e.alloc(Uuid::Genesis(0), from);
            e.entity(from, room, first, true, false);
            let changed = unlike(e, first, fresh);
            if !changed.is_empty() {
                let raised = raised(p, from, to, room);
                for what in changed {
                    let by: Vec<_> = LISTS.iter().enumerate().filter(|(k, (n, _, l))| raised >> k & 1 != 0 && (l.contains(&what) || what == "its name" && NAMED.contains(n))).collect();
                    if let [(_, (list, ..))] = by[..] {
                        self.needed.insert((list, what));
                    }
                }
            }
            e.free.extend([told, fresh, first]);
        }
    }

    /// Changes that no room of the fixture has, or none that a list tells of alone: made up, on a pilot's ship.
    fn by_hand(all: &mut Changes) {
        use sim::groups::{FleetState, NpcExtra, PlayerState, ProjectileExtra, TravelState, WorldEntityState};
        use sim::systems::{ai2::Assisting, asteroids::Debris, escorts::EscortState, player::{hail::Haggle, nav}, travel::{Jump, JumpStage}};
        let g = fixture::everything().into_iter().find(|g| g.name == "pilot_records").unwrap();
        let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
        let carried = sim::systems::reputation::CARRIED.iter().map(|n| s.data.law.carried.number((*n, serde_json::json!({"any": 1})))).collect::<Vec<_>>();
        // (A rock with something in it.)
        let food = s.data.cargo_keys.number("food".into());
        let box_of = s.data.encounters.asteroids.len() as u16;
        s.data.encounters.asteroids.push(sim::systems::asteroids::AsteroidInfo { yield_key: Some(food), ..Default::default() });
        let (w, room, mut e) = (&s.world, Room::of(&s.data), [Encoder::new(), probe()]);
        let ship = w.entities.iter().find(|e| e.c.kind == Kind::Ship && w.group::<PlayerState>(&e.c).is_some()).expect("a pilot's ship");
        let v = View { uuid: Some(ship.uuid), ..View::entity(w, &s.data, &ship.c) };
        macro_rules! one {
            ($group:literal, $from:expr, $to:expr) => {
                all.one(&mut e, &$from, &$to, room, ($group, "by hand"));
                all.one(&mut e, &$to, &$from, room, ($group, "by hand"));
            };
        }
        let (extra, travel, world, npc, escort) = (ProjectileExtra::EMPTY, TravelState::EMPTY, WorldEntityState::EMPTY, NpcExtra::EMPTY, EscortState::EMPTY);
        one!("extra", View { extra: Some(&extra), ..v }, View { extra: Some(&ProjectileExtra { tractor_pulls: Some(true), ..extra }), ..v });
        let arrives = TravelState { gate_arrival: Some(nav::GateArrival { destination: None, emergence_angle: None, draw: 0.5 }), hyperspace_arrival: Some(5.0), ..travel };
        one!("travel", View { travel: Some(&travel), ..v }, View { travel: Some(&arrives), ..v });
        // A person who is asked for mercy; and who is asked again.
        let begged = TravelState { mercy_haggle: Some(true), ..travel };
        let ask = Haggle { ship: ship.uuid, player: ship.uuid, channel: Some(1.0), asks: 1.0, countered: false };
        let (once, twice) = ([ask], [Haggle { asks: 2.0, ..ask }]);
        let of = View { travel: Some(&begged), haggles: &once, ..v };
        one!("travel", View { travel: Some(&travel), ..of }, of);
        one!("haggles", of, View { haggles: &twice, ..of });
        // The way of a jump is in the player's group, the jump in another.
        let jumps = TravelState { jump: Some(Jump { stage: JumpStage::Spinup, direction: 0.0, stage_start: None, brake: None, to: Some(0), follows: None, depart_at: None, double_speed: false }), ..travel };
        let (mut there, mut via) = (PlayerState::EMPTY, PlayerState::EMPTY);
        (there.peer, via.peer) = (v.player.unwrap().peer, v.player.unwrap().peer);
        via.jump_via = Some(nav::Via::from_slice(&[0], &mut Default::default()));
        one!("player", View { travel: Some(&jumps), player: Some(&there), ..v }, View { travel: Some(&jumps), player: Some(&via), ..v });
        // What a pilot has aimed at is in the player's, that there is an aim at all in the other.
        let aims = TravelState { planet_target: Some(sim::systems::travel::PlanetTarget), ..travel };
        let mut stellar = PlayerState::EMPTY;
        (stellar.peer, stellar.stellar) = (there.peer, Some(nav::StellarTarget { target: Some(ship.uuid), ..Default::default() }));
        one!("player", View { travel: Some(&aims), player: Some(&there), ..v }, View { travel: Some(&aims), player: Some(&stellar), ..v });
        // Boxes, the room's speed and a wormhole's window are of other things than ships, but the encoders of these ask no kind.
        let of_world = WorldEntityState { debris: Some(Debris { kind: box_of, expires: 1.0 }), room_speed: Some(2.0), wormhole_window: Some(nav::WormholeWindow { destination: None, draw: 0.5, until: 1.0 }), ..WorldEntityState::EMPTY };
        one!("world_entity", View { world_entity: Some(&world), ..v }, View { world_entity: Some(&of_world), ..v });
        one!("npc_extra", View { npc_extra: Some(&npc), ..v }, View { npc_extra: Some(&NpcExtra { assisting: Some(Assisting { client: ship.uuid, fuel_to: None }), ..npc }), ..v });
        let look = (ship.c.ship.unwrap() + 1) % s.data.ship_ids.len() as u32;
        one!("escort", View { escort: Some(&escort), ..v }, View { escort: Some(&EscortState { returning: true, look: Some(look), ..escort }), ..v });
        let mut orders = FleetState::EMPTY;
        orders.restrict_turrets = Some(true);
        one!("fleet", View { fleet: Some(&FleetState::EMPTY), ..v }, View { fleet: Some(&orders), ..v });
        let mut clock = MissionState::EMPTY;
        clock.clock = Some(Some(1.0));
        one!("mission", View { mission: Some(&MissionState::EMPTY), ..v }, View { mission: Some(&clock), ..v });
        let without = Pilot::new(ship.uuid);
        let mut with = Pilot::new(ship.uuid);
        with.carried = Some(carried);
        let (without, with) = ([without], [with]);
        one!("pilots", View { pilots: &without, ..v }, View { pilots: &with, ..v });
    }

    /// The lists by name, and the mask that each becomes.
    #[allow(clippy::type_complexity)]
    const LISTS: [(&str, fn(&mut Masks) -> &mut u128, &[&str]); 17] = [
        ("ROW", |m| &mut m.row, FROM_ROW), ("WEAPONS", |m| &mut m.weapons, FROM_WEAPONS), ("OUTFITS", |m| &mut m.outfits, FROM_OUTFITS), ("NPC", |m| &mut m.npc, FROM_NPC),
        ("HOLD", |m| &mut m.hold, FROM_HOLD), ("STATUS", |m| &mut m.status, FROM_STATUS), ("EXTRA", |m| &mut m.extra, FROM_EXTRA), ("TRAVEL", |m| &mut m.travel, FROM_TRAVEL),
        ("WORLD", |m| &mut m.world, FROM_WORLD), ("NPC_EXTRA", |m| &mut m.npc_extra, FROM_NPC_EXTRA), ("ESCORT", |m| &mut m.escort, FROM_ESCORT), ("PLAYER", |m| &mut m.player, FROM_PLAYER),
        ("PILOT", |m| &mut m.pilot, FROM_PILOT), ("FLEET", |m| &mut m.fleet, FROM_FLEET), ("MISSION", |m| &mut m.mission, FROM_MISSION), ("AGGRESSION", |m| &mut m.aggression, FROM_AGGRESSION),
        ("HAGGLES", |m| &mut m.haggles, FROM_HAGGLES)];

    /// Those whose change makes `entity` look at the name again.
    const NAMED: [&str; 5] = ["ROW", "TRAVEL", "ESCORT", "WORLD", "EXTRA"];

    /// An encoder in which the nth of `LISTS` has the nth component alone, and every component is there whatever is read: what
    /// it holds after a change says which masks the change raises.
    fn probe() -> Encoder {
        let mut e = Encoder::new();
        for (k, (_, mask, _)) in LISTS.iter().enumerate() {
            *mask(&mut e.masks) = 1 << probed(k);
        }
        e.encoders.iter_mut().for_each(|f| *f = |_, _| true);
        e
    }
    fn probed(k: usize) -> usize {
        (0..dc::COMPONENTS.len()).filter(|&c| !TYPED.contains(&dc::COMPONENTS[c])).nth(k).unwrap()
    }
    /// Which of `LISTS` are looked through when `from` has become `to`.
    fn raised<'d>(p: &mut Encoder, from: &View<'_, 'd>, to: &View<'_, 'd>, room: Room<'d>) -> u32 {
        let slot = p.alloc(Uuid::Genesis(0), from);
        p.entity(from, room, slot, true, false);
        p.shadows[slot as usize].present = 0;
        p.entity(to, room, slot, false, false);
        p.free.push(slot);
        let there = p.shadows[slot as usize].present;
        (0..LISTS.len()).filter(|&k| there >> probed(k) & 1 != 0).fold(0, |m, k| m | 1 << k)
    }

    /// Which components, or the name, the display has otherwise in two slots of one encoder.
    fn unlike(e: &Encoder, a: u32, b: u32) -> Vec<&'static str> {
        let (a, b) = (&e.shadows[a as usize], &e.shadows[b as usize]);
        let sent = |s: &Shadow, k: usize| s.sent.iter().find(|x| x.0 as usize == k).filter(|_| s.present >> k & 1 != 0)
            // (As JSON has the numbers: `num_eq`.)
            .map(|x| (x.1.ops.clone(), x.1.nums.iter().map(|&n| if n.is_finite() { (n + 0.0).to_bits() } else { f64::NAN.to_bits() }).collect::<Vec<_>>()));
        let typed = |k: usize| TYPED.contains(&dc::COMPONENTS[k]) && !(a.shield.map(|s| s.current) == b.shield.map(|s| s.current) && a.armor.map(|s| s.current) == b.armor.map(|s| s.current)
            && a.movement.is_some() == b.movement.is_some() && a.movement.as_ref().zip(b.movement.as_ref()).is_none_or(|(a, b)| movement_eq(a, b)));
        (0..dc::COMPONENTS.len()).filter(|&k| a.present >> k & 1 != b.present >> k & 1 || sent(a, k) != sent(b, k) || typed(k)).map(|k| dc::COMPONENTS[k])
            .chain((a.name != b.name).then_some("its name")).collect()
    }

    /// `c` with what `Row` has of it, and the three components that are compared by themselves.
    fn only_row(c: &sim::components::Components) -> sim::components::Components {
        let mut o = sim::components::Components::new(c.kind);
        (o.movement, o.shield, o.armor, o.anim_frames) = (c.movement, c.shield, c.armor, c.anim_frames);
        (o.ship, o.physics, o.create_time, o.animation, o.target, o.projectile) = (c.ship, c.physics, c.create_time, c.animation, c.target, c.projectile);
        (o.source, o.owner, o.firing_group, o.jam_decision, o.disabled) = (c.source, c.owner, c.firing_group, c.jam_decision, c.disabled);
        (o.death_ai, o.govt, o.firing_group_govt) = (c.death_ai, c.govt, c.firing_group_govt);
        o
    }

    /// A pilot has gone and another has come, whose uuid has the number (and may have the address) that
    /// the first one's had.
    #[test]
    fn a_number_used_again_is_a_new_string() {
        use sim::components::Kind;
        use sim::world::Time;
        let mut data = Data::default();
        data.instance = "nova:128".into();
        let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
        let mut log = sim::inputs::InputLog::from_json(r#"{"ships":[],"frames":[]}"#, &mut data).unwrap();
        let mut e = Encoder::new();
        // (What the display makes of a message: ids to strings, each as it was when it came.)
        let mut known: Vec<String> = Vec::new();
        let mut encode = |w: &mut World, data: &Data, e: &mut Encoder| {
            e.encode(w, data);
            // SAFETY: strings of `data`, which is there.
            known.extend(e.fresh.iter().map(|&(p, l)| String::from_utf8(unsafe { std::slice::from_raw_parts(p, l) }.to_vec()).unwrap()));
            let n = e.wire.ops[0] as usize;
            (n == 1).then(|| known[e.wire.ops[10] as usize].clone())
        };
        let mut last = None;
        // (It matters when a new string lies where one that was sent lay: until that has happened ten times.)
        let (mut lay, mut again, mut k) = (std::collections::HashSet::new(), 0, 0);
        while again < 10 {
            k += 1;
            assert!(k < 100_000, "no string lay where another had");
            let u = data.intern(&format!("pilot {k:099}"));
            let i = w.insert(u, sim::components::Components::new(Kind::World));
            w.group_or_insert::<WorldEntityState>(i);
            assert_eq!(encode(&mut w, &data, &mut e), Some(format!("pilot {k:099}")));
            again += e.fresh.iter().filter(|&&(p, l)| l == 105 && !lay.insert(p as usize)).count();
            // It is gone from the room, but the display has not heard of it: its number stays.
            w.remove(u);
            w.compact();
            let now = w.clone();
            sim::unused::free(&mut data, &mut log, 0, &now, &now, &e.shown());
            assert_eq!(data.names.used(), 1);
            encode(&mut w, &data, &mut e);
            sim::unused::free(&mut data, &mut log, 0, &now, &now, &e.shown());
            assert_eq!((data.names.used(), last.replace(u).unwrap_or(u)), (0, u));
        }
    }

    /// The grant of a person who is nobody's cast may name an oütf that the data lack, once such a ship is let in (`Data::named_outfit`). Its id is
    /// made for the message, so it is kept with the encoder: read after all else was written, and known by its text the next time.
    #[test]
    fn a_string_that_is_made_is_kept() {
        let mut persons = 0;
        for g in fixture::everything() {
            let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
            for i in 0..s.world.entities.len() {
                let Some(mut p) = s.world.group::<TravelState>(&s.world.entities[i].c).and_then(|t| t.person) else { continue };
                if p.grant.is_none() {
                    continue;
                }
                p.grant = Some(s.data.missions.intern(r#"{"outfits":["nova:no such oütf"],"count":1,"chance":100}"#));
                s.world.group_mut::<TravelState>(i).unwrap().person = Some(p);
                persons += 1;
                let mut e = Encoder::new();
                let mut told = |e: &mut Encoder| {
                    e.encode(&mut s.world, &s.data);
                    let _taken: Vec<_> = (0..20_000).map(|n| vec![0u8; 1 + n % 100]).collect();
                    // SAFETY: strings of `data` and of the encoder, which are there.
                    e.fresh.iter().map(|&(p, l)| String::from_utf8(unsafe { std::slice::from_raw_parts(p, l) }.to_vec()).unwrap()).collect::<Vec<_>>()
                };
                assert_eq!(told(&mut e).iter().filter(|s| *s == "nova:no such oütf").count(), 1, "{}", g.name);
                e.shadows.iter_mut().for_each(|s| s.sent.clear());
                e.order.clear();
                assert_eq!(told(&mut e), Vec::<String>::new(), "{}: told twice", g.name);
            }
        }
        assert!(persons > 0, "nobody whose booty is their own");
    }

    /// A pilot is refused after a message was sent, and another comes, whose strings may lie where that one's lay.
    #[test]
    fn a_refused_input_leaves_no_string_to_the_display() {
        let (mut refused, mut came) = (0, 0);
        for g in fixture::everything() {
            let mut inputs = g.inputs.clone();
            if !inputs["records"].is_array() {
                continue;
            }
            let Some(first) = fixture::inputs_of(&mut inputs).find(|i| i["kind"] == "addEntity").map(|i| i["uuid"].as_str().unwrap().to_string()) else { continue };
            let named = |name: &str, unfit: bool| {
                let mut i: serde_json::Value = serde_json::from_str(&g.inputs.to_string().replace(&format!("\"{first}\""), &format!("\"{name}\""))).unwrap();
                if unfit {
                    fixture::unfit(fixture::ship(&mut i, name));
                }
                i.to_string()
            };
            let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
            let (start, mut e, mut known) = (s.world.snapshot(), Encoder::new(), Vec::new());
            for k in 0..12 {
                // (Every other one is refused: of as many bytes as the next, who is let in.)
                let (name, unfit) = (format!("pilot {k:0>20}"), k % 2 == 0);
                s.world.restore_from(&start);
                let log = sim::inputs::InputLog::from_json(&named(&name, unfit), &mut s.data).unwrap();
                let mut seen = false;
                for t in 0..log.frames.len().min(120) {
                    log.apply(&mut s.world, &s.data, t).unwrap();
                    sim::step_raw(&mut s.world, &s.data);
                    e.encode(&mut s.world, &s.data);
                    // SAFETY: strings of `data` and of the encoder, which are there.
                    known.extend(e.fresh.iter().map(|&(p, l)| String::from_utf8(unsafe { std::slice::from_raw_parts(p, l) }.to_vec()).unwrap()));
                    let there = s.world.entities.iter().any(|x| s.data.format_uuid(x.uuid) == name);
                    if there && !seen {
                        assert!(known.contains(&name), "{}: {name} is not told", g.name);
                    }
                    seen |= there;
                }
                assert!(!(unfit && seen), "{}: {name} was let in", g.name);
                refused += unfit as usize;
                came += seen as usize;
            }
        }
        assert!(refused > 0 && came > 0, "{refused} refused, {came} came");
    }

    #[test]
    fn strings_keep_their_ids() {
        let mut i = Interner::default();
        let names: Vec<String> = (0..1000).map(|n| format!("name{n}")).collect();
        let ids: Vec<u32> = names.iter().map(|n| i.id(n)).collect();
        assert_eq!(ids, (0..1000).collect::<Vec<_>>());
        assert!(names.iter().zip(&ids).all(|(n, &k)| i.id(n) == k));
        assert_eq!(i.id(""), i.id(&String::new()));
        // The same texts in other places, and more places than there are texts.
        let copies: Vec<Vec<String>> = (0..5).map(|_| names.clone()).collect();
        i.fresh.clear();
        assert!(copies.iter().flat_map(|c| c.iter().zip(&ids)).all(|(n, &k)| i.id(n) == k));
        assert_eq!(i.fresh.len(), 0);
    }

    /// (What `STRINGS` is made for is what the decoder does.)
    #[test]
    fn the_decoder_can_tell_uuids_apart() {
        let decoder = include_str!("../../../../packages/nova/src/rust_engine/frame_decoder.ts");
        assert!(decoder.contains(&format!("const KEY_STEP = {KEY_STEP:#x};")) && decoder.contains("const key = prefix * KEY_STEP + n;"));
    }

    /// Long before the ids run out of their 28 bits the display must start over; a new encoder counts anew.
    #[test]
    fn a_display_can_be_full() {
        const { assert!(STRINGS < 1 << 27) };
        let mut e = Encoder::new();
        for (n, full) in [(0, false), (STRINGS - 1, false), (STRINGS, true), (1 << 28, true)] {
            e.wire.strings.n = n;
            assert_eq!(e.full(), full, "{n}");
        }
        assert!(!Encoder::new().full());
    }
}
