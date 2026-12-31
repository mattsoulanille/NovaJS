//! The whole-state digest: a bit-exact port of nova `hashSimulationState`
//! (packages/nova/src/nova_plugin/simulation_digest.ts), which is nova_ecs
//! `hashSimulation` (nova_ecs/src/plugins/world_hash.ts) over
//! `SIMULATION_DIGEST_RESOURCES` (snapshot_policies.ts: time, random,
//! idFactory) with `PEER_LOCAL_COMPONENTS` (PlayerShipSelector) excluded.
//!
//! # What the TS hashes
//!
//! * **Hash function:** 32-bit FNV-1a (`Math.imul(h ^ byte, 0x01000193)`),
//!   streamed over a structural encoding with type tags (`Sink`): numbers
//!   as their 8 IEEE-754 bytes little-endian (all NaNs one tag, -0 != 0),
//!   strings as their UTF-16 length (4 bytes LE) then each UTF-16 code unit
//!   (`charCodeAt`, mixed as one value, NOT split into bytes), object keys
//!   in sorted UTF-16 order with `undefined`-valued keys skipped, arrays in
//!   index order (a TS Map encodes as `[key, value][]` in insertion order).
//! * **Which components:** exactly the components registered with the
//!   world's Serializer (SerializerResource.componentTypes), minus
//!   PEER_LOCAL_COMPONENTS. Many simulation components are NOT registered
//!   (WeaponsComponent, hulls, BlastComponent, GuidanceComponent,
//!   ShipExplodingComponent, ...) and are not hashed. Each registered one is
//!   hashed in its serializer-ENCODED form (`codec.encode`), or directly for
//!   identity codecs; flat all-primitive record codecs hash only the codec's
//!   own keys (`fixedPrimitives`). `rust/ts_harness/digest.mjs
//!   componentKinds` prints the kind of every registered component.
//! * **Order independence:** per entity, `h = FNV(0x10 + name | 0x11)`,
//!   then the component count (u32), then per component in NAME order:
//!   `mixString(name)` and the encoded value. Entities are combined in
//!   sorted-uuid order (JS default sort = UTF-16 order):
//!   `combined = mixU32(mixString(combined, uuid), entityHash)`. Entity
//!   insertion order and component insertion order do not matter.
//! * **Resources:** `sim = mixU32(FNV_OFFSET, entityHash)`, then per
//!   resource in list order `mixU32(mixString(sim, name), resourceHash)`,
//!   `resourceHash = hashValue(mixString(FNV_OFFSET, name), save(resource))`:
//!   time `{delta_ms, delta_s, frame, time}`, random `[s0, s1, s2, s3]`
//!   (u32s as numbers), idFactory the count.
//! * **Host dependence:** none found. Map iteration is insertion order
//!   (deterministic), object property order is sorted away, numbers are
//!   hashed by bit pattern (no JSON number formatting). One identity
//!   subtlety: an AnimationComponent encodes as the `{owner, id}` of the
//!   FIRST cached record (ship, planet, weapon, asteroid order) holding that
//!   Animation object (game_data_ref.ts `animationRef`); every record has
//!   its own Animation object, so it is the entity's own shïp / wëap.
//!
//! # Where each component's encoder lives
//!
//! `components.rs`: one function per TS component plus one line in its
//! `COMPONENTS` table (sorted by name). Porters adding a TS component that
//! the Serializer registers add it there (README "Adding a system").
//! The harness refuses a TS entity carrying a registered component that is
//! not in the table (`nova_sim digest-components`, `compare_digests.mjs`).
//!
//! # Entities Rust does not simulate
//!
//! The TS world also holds the system's planets, the `singleton` entity
//! and (with traffic) the `npc spawner`. Since the travel track they are
//! live entities in every stage (`Kind::World`, their state in the
//! `WorldEntityState` group, loaded by `systems::travel::load_world_entities`
//! from the bundle's `statics`), hashed through `View::entity` like any
//! other. `Data::static_entities` (frozen, `View::stat`) is no longer filled
//! by the loader; only hand-built test worlds use it.

pub mod components;

use crate::components::{Components, Kind, MovementState, ShipParts};
use crate::data::Data;
use crate::groups::{NpcExtra, ProjectileExtra, ShipStatus, TravelState, WorldEntityState};
use crate::world::{Uuid, World};
use serde_json::Value;
use std::fmt::Write;

pub const FNV_OFFSET: u32 = 0x811c_9dc5;
pub const FNV_PRIME: u32 = 0x0100_0193;

const TAG_NULL: u32 = 0x01;
const TAG_UNDEFINED: u32 = 0x02;
const TAG_BOOL_FALSE: u32 = 0x03;
const TAG_BOOL_TRUE: u32 = 0x04;
const TAG_NUMBER: u32 = 0x05;
const TAG_NAN: u32 = 0x06;
const TAG_STRING: u32 = 0x07;
const TAG_ARRAY: u32 = 0x08;
const TAG_OBJECT: u32 = 0x09;
const TAG_OBJECT_END: u32 = 0x0a;

/// The structural encoding world_hash.ts `hashValue` streams. Encoders
/// write an object as `obj`, then `key` + value per present key in sorted
/// UTF-16 order (skip undefined-valued keys), then `end`; an array as
/// `arr(len)` then its elements.
///
/// `'d`: a key and a string are the program's own or lie in `Data`. The display bridge (crates/bridge) knows them by where they lie and
/// reads them when the encoders are done, so one that is made here, or borrowed of the World, may not come to it: it does not compile.
/// ```compile_fail,E0597
/// fn id<'d, S: sim::digest::Sink<'d>>(s: &mut S, n: u32) {
///     let id = format!("nova:{n}");
///     s.str(&id);
/// }
/// ```
/// It goes in pieces, `str_parts`:
/// ```
/// fn id<'d, S: sim::digest::Sink<'d>>(s: &mut S, n: u32) {
///     s.str_parts(&[&format!("nova:{n}")]);
/// }
/// ```
pub trait Sink<'d> {
    fn obj(&mut self);
    fn end(&mut self);
    fn key(&mut self, k: &'d str);
    fn num(&mut self, n: f64);
    fn str(&mut self, s: &'d str);
    fn boolean(&mut self, b: bool);
    fn null(&mut self);
    fn undef(&mut self);
    fn arr(&mut self, len: u32);

    /// A string value given as pieces (no allocation in the hasher), or one that was made for this: it need not last.
    fn str_parts(&mut self, parts: &[&str]);

    fn opt_num(&mut self, n: Option<f64>) {
        match n {
            Some(n) => self.num(n),
            None => self.null(),
        }
    }

    /// A uuid string value. The display bridge (crates/bridge) overrides it
    /// to send the compact id instead of the text.
    #[inline]
    fn uuid(&mut self, data: &Data, u: Uuid) {
        let mut digits = [0u8; 10];
        self.str_parts(&uuid_parts(data, u, &mut digits));
    }
}

/// A consumer of FNV-1a mix inputs (`h = imul(h ^ v, FNV_PRIME)`): the
/// hasher itself (`Fnv`), or a buffer of the inputs (`MixBuf`) hashed later
/// several entities at a time. Every input fits 16 bits (tags, bytes,
/// UTF-16 code units).
pub trait Mixer {
    fn mix(&mut self, v: u32);

    /// world_hash.ts `mixUint32`.
    #[inline]
    fn mix_u32(&mut self, u: u32) {
        self.mix(u & 0xff);
        self.mix((u >> 8) & 0xff);
        self.mix((u >> 16) & 0xff);
        self.mix(u >> 24);
    }
    /// world_hash.ts `mixString` of the concatenation of `parts`: UTF-16
    /// length, then each UTF-16 code unit.
    #[inline]
    fn mix_string_parts(&mut self, parts: &[&str]) {
        if parts.iter().all(|p| p.is_ascii()) {
            self.mix_u32(parts.iter().map(|p| p.len()).sum::<usize>() as u32);
            for p in parts {
                for &b in p.as_bytes() {
                    self.mix(b as u32);
                }
            }
        } else {
            self.mix_u32(parts.iter().map(|p| p.encode_utf16().count()).sum::<usize>() as u32);
            for p in parts {
                for u in p.encode_utf16() {
                    self.mix(u as u32);
                }
            }
        }
    }
    #[inline]
    fn mix_string(&mut self, s: &str) {
        self.mix_string_parts(&[s]);
    }
    /// TAG_NUMBER then the 8 bytes of an f64, little-endian.
    #[inline]
    fn mix_num_bits(&mut self, bits: u64) {
        self.mix(TAG_NUMBER);
        for b in bits.to_le_bytes() {
            self.mix(b as u32);
        }
    }
}

/// The FNV-1a state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fnv(pub u32);

impl Mixer for Fnv {
    #[inline(always)]
    fn mix(&mut self, v: u32) {
        self.0 = (self.0 ^ v).wrapping_mul(FNV_PRIME);
    }
}

/// The mix inputs of one or more entities, hashed by `hash_lanes`.
#[derive(Default)]
pub struct MixBuf(pub Vec<u16>);

impl Mixer for MixBuf {
    #[inline(always)]
    fn mix(&mut self, v: u32) {
        debug_assert!(v <= 0xffff);
        self.0.push(v as u16);
    }
    #[inline(always)]
    fn mix_u32(&mut self, u: u32) {
        self.0.extend_from_slice(&[(u & 0xff) as u16, ((u >> 8) & 0xff) as u16,
            ((u >> 16) & 0xff) as u16, (u >> 24) as u16]);
    }
    #[inline]
    fn mix_string_parts(&mut self, parts: &[&str]) {
        if parts.iter().all(|p| p.is_ascii()) {
            self.mix_u32(parts.iter().map(|p| p.len()).sum::<usize>() as u32);
            for p in parts {
                self.0.extend(p.bytes().map(|b| b as u16));
            }
        } else {
            self.mix_u32(parts.iter().map(|p| p.encode_utf16().count()).sum::<usize>() as u32);
            for p in parts {
                self.0.extend(p.encode_utf16());
            }
        }
    }
    #[inline(always)]
    fn mix_num_bits(&mut self, bits: u64) {
        let b = bits.to_le_bytes();
        self.0.extend_from_slice(&[TAG_NUMBER as u16, b[0] as u16, b[1] as u16, b[2] as u16, b[3] as u16,
            b[4] as u16, b[5] as u16, b[6] as u16, b[7] as u16]);
    }
    #[inline]
    fn mix_string(&mut self, s: &str) {
        if s.is_ascii() {
            self.mix_u32(s.len() as u32);
            self.0.extend(s.bytes().map(|b| b as u16));
        } else {
            self.mix_string_parts(&[s]);
        }
    }
}

macro_rules! sink_for_mixer {
    ($t:ty) => {
        impl<'d> Sink<'d> for $t {
            #[inline]
            fn obj(&mut self) { self.mix(TAG_OBJECT); }
            #[inline]
            fn end(&mut self) { self.mix(TAG_OBJECT_END); }
            #[inline]
            fn key(&mut self, k: &str) { self.mix_string(k); }
            #[inline]
            fn num(&mut self, n: f64) {
                if n.is_nan() {
                    self.mix(TAG_NAN);
                    return;
                }
                self.mix_num_bits(n.to_bits());
            }
            #[inline]
            fn str(&mut self, s: &str) {
                self.mix(TAG_STRING);
                self.mix_string(s);
            }
            #[inline]
            fn str_parts(&mut self, parts: &[&str]) {
                self.mix(TAG_STRING);
                self.mix_string_parts(parts);
            }
            #[inline]
            fn boolean(&mut self, b: bool) { self.mix(if b { TAG_BOOL_TRUE } else { TAG_BOOL_FALSE }); }
            #[inline]
            fn null(&mut self) { self.mix(TAG_NULL); }
            #[inline]
            fn undef(&mut self) { self.mix(TAG_UNDEFINED); }
            #[inline]
            fn arr(&mut self, len: u32) {
                self.mix(TAG_ARRAY);
                self.mix_u32(len);
            }
        }
    };
}
sink_for_mixer!(Fnv);
sink_for_mixer!(MixBuf);

/// FNV-1a (from FNV_OFFSET) of each entity's mix inputs
/// `buf[offs[i]..offs[i + 1]]` into `out[i]`. Bit-identical to mixing them
/// one by one; four independent chains run interleaved, because a single
/// chain is bound by the latency of its dependent xor+multiply steps.
pub fn hash_lanes(buf: &[u16], offs: &[usize], out: &mut Vec<u32>) {
    let n = offs.len() - 1;
    out.clear();
    out.resize(n, 0);
    let one = |h: u32, s: &[u16]| s.iter().fold(h, |h, &v| (h ^ v as u32).wrapping_mul(FNV_PRIME));
    let mut i = 0;
    while i + 4 <= n {
        let sl = |k: usize| &buf[offs[i + k]..offs[i + k + 1]];
        let (s0, s1, s2, s3) = (sl(0), sl(1), sl(2), sl(3));
        let m = s0.len().min(s1.len()).min(s2.len()).min(s3.len());
        let (mut h0, mut h1, mut h2, mut h3) = (FNV_OFFSET, FNV_OFFSET, FNV_OFFSET, FNV_OFFSET);
        for (((a, b), c), d) in s0[..m].iter().zip(&s1[..m]).zip(&s2[..m]).zip(&s3[..m]) {
            h0 = (h0 ^ *a as u32).wrapping_mul(FNV_PRIME);
            h1 = (h1 ^ *b as u32).wrapping_mul(FNV_PRIME);
            h2 = (h2 ^ *c as u32).wrapping_mul(FNV_PRIME);
            h3 = (h3 ^ *d as u32).wrapping_mul(FNV_PRIME);
        }
        out[i] = one(h0, &s0[m..]);
        out[i + 1] = one(h1, &s1[m..]);
        out[i + 2] = one(h2, &s2[m..]);
        out[i + 3] = one(h3, &s3[m..]);
        i += 4;
    }
    for k in i..n {
        out[k] = one(FNV_OFFSET, &buf[offs[k]..offs[k + 1]]);
    }
}

/// Writes nothing: used to ask an encoder whether its component is present.
pub struct NullSink;

impl<'d> Sink<'d> for NullSink {
    #[inline] fn obj(&mut self) {}
    #[inline] fn end(&mut self) {}
    #[inline] fn key(&mut self, _: &str) {}
    #[inline] fn num(&mut self, _: f64) {}
    #[inline] fn str(&mut self, _: &str) {}
    #[inline] fn str_parts(&mut self, _: &[&str]) {}
    #[inline] fn boolean(&mut self, _: bool) {}
    #[inline] fn null(&mut self) {}
    #[inline] fn undef(&mut self) {}
    #[inline] fn arr(&mut self, _: u32) {}
}

/// The token stream of ts_harness/digest.mjs (diagnostics: which value of
/// which component differs). Also checks that every object's keys come in
/// strictly increasing UTF-16 order, the invariant the hash relies on.
#[derive(Default)]
pub struct TokenSink {
    pub out: String,
    keys: Vec<Option<Vec<u16>>>,
}

impl TokenSink {
    fn tok(&mut self, t: &str) {
        if !self.out.is_empty() {
            self.out.push(',');
        }
        self.out.push_str(t);
    }
}

impl<'d> Sink<'d> for TokenSink {
    fn obj(&mut self) { self.tok("[\"o\"]"); self.keys.push(None); }
    fn end(&mut self) { self.tok("[\"e\"]"); self.keys.pop().expect("digest encoder: end without obj"); }
    fn key(&mut self, k: &str) {
        let units: Vec<u16> = k.encode_utf16().collect();
        let last = self.keys.last_mut().expect("digest encoder: key outside an object");
        if let Some(prev) = last {
            assert!(*prev < units, "digest encoder: key {:?} after {:?} (keys must be sorted)",
                k, String::from_utf16_lossy(prev));
        }
        *last = Some(units);
        self.tok(&format!("[\"k\",{}]", crate::trace::json_str(k)));
    }
    fn num(&mut self, n: f64) {
        if n.is_nan() {
            self.tok("[\"nan\"]");
        } else {
            self.tok(&format!("[\"n\",\"{:016x}\"]", n.to_bits()));
        }
    }
    fn str(&mut self, s: &str) { self.tok(&format!("[\"s\",{}]", crate::trace::json_str(s))); }
    fn str_parts(&mut self, parts: &[&str]) { Sink::str(self, &parts.concat()); }
    fn boolean(&mut self, b: bool) { self.tok(if b { "[\"t\"]" } else { "[\"f\"]" }); }
    fn null(&mut self) { self.tok("[\"null\"]"); }
    fn undef(&mut self) { self.tok("[\"u\"]"); }
    fn arr(&mut self, len: u32) { self.tok(&format!("[\"a\",{}]", len)); }
}

// ------------------------------------------------------------ entities

/// A TS entity Rust does not simulate (a planet, the singleton), frozen at
/// genesis: nothing in the slice changes it (see the module doc).
#[derive(Debug, Clone, Default)]
pub struct StaticEntity {
    pub uuid: String,
    pub name: Option<String>,
    /// TS 'MovementState'.
    pub movement: Option<MovementState>,
    /// TS 'ProjectileFireTime' (CreateTimeProvider stamps every entity).
    pub create_time: Option<f64>,
    /// TS 'Planet' `.id`.
    pub planet: Option<String>,
    /// TS 'PlanetData' (GameDataRef) `.id`.
    pub planet_data: Option<String>,
    /// TS 'MultiplayerData' `.owner`.
    pub multiplayer_owner: Option<String>,
}

/// The static (genesis-only) values of one TS WeaponState: the fields no
/// system of the slice writes (`WeaponSlot::statics` indexes these).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WeaponStateStatic {
    pub reach: Option<f64>,
    pub sub_reach: Option<f64>,
    pub suicide_reach: Option<f64>,
    pub turreted: Option<bool>,
    pub ammo_outfits: Option<Vec<String>>,
    /// The same, those that the data have, by number (`npc::has_rounds`).
    pub ammo: Option<Vec<u16>>,
    /// Of a wëap that the data lack (`GameTables::missing_weapon`): which.
    pub missing: Option<crate::reused::GoneNo>,
    /// A `fireGroup` that is none of the three (`FireGroup::Other`): TS takes any text.
    pub fire_group: Option<String>,
}

/// What an encoder reads: a simulated entity (`c`, its groups) or a
/// static one (`st`). One field per group (crate::groups); `View::entity`
/// fills them all, so an encoder reads `v.status?.field` directly.
#[derive(Clone, Copy)]
pub struct View<'a, 'd: 'a> {
    pub data: &'d Data,
    pub c: Option<&'a Components>,
    pub parts: Option<&'a ShipParts>,
    /// The lists of `parts` that are not inline. (Those of the other groups: `world`.)
    pub spill: &'a crate::spill::Spill,
    /// What the groups are in. (None: a static entity, which has none.)
    pub world: Option<&'a World>,
    pub status: Option<&'a ShipStatus>,
    pub extra: Option<&'a ProjectileExtra>,
    pub travel: Option<&'a TravelState>,
    pub world_entity: Option<&'a WorldEntityState>,
    pub npc_extra: Option<&'a NpcExtra>,
    /// The escorts stage's state (crate::systems::escorts::escort_of).
    pub escort: Option<&'a crate::systems::escorts::EscortState>,
    // ---- player track
    pub player: Option<&'a crate::groups::PlayerState>,
    pub fleet: Option<&'a crate::groups::FleetState>, // player-escorts track
    /// `World::aggression`, and the entity's uuid to find its own in it.
    pub aggression: &'a [crate::systems::player::aggression::Entry],
    /// `World::haggles`.
    pub haggles: &'a [crate::systems::player::hail::Haggle],
    pub uuid: Option<Uuid>,
    /// The missions stage's state (crate::systems::missions::mission_of).
    pub mission: Option<&'a crate::systems::missions::MissionState>,
    /// `World::pilots` (crate::systems::reputation), found by `uuid`.
    pub pilots: &'a [crate::systems::reputation::Pilot],
    pub st: Option<&'d StaticEntity>,
}

impl<'a, 'd: 'a> View<'a, 'd> {
    /// A simulated entity's view, with every group it holds.
    #[inline]
    pub fn entity(w: &'a World, data: &'d Data, c: &'a Components) -> View<'a, 'd> {
        View { data, c: Some(c), parts: w.group(c), spill: w.spill(), world: Some(w), status: w.group(c), extra: w.group(c),
            travel: w.group(c), world_entity: w.group(c),
            npc_extra: w.group(c), escort: w.group(c), player: w.group(c), fleet: w.group(c), mission: w.group(c),
            aggression: &w.aggression, haggles: &w.haggles, uuid: None, pilots: &w.pilots, st: None }
    }

    /// What the lists of its `G` spill into (for `List::of`).
    #[inline]
    pub fn pools<G: crate::groups::Group>(&self) -> &'a G::Pool {
        &G::table(self.world.expect("a group is in a world")).spill
    }

    /// A static entity's view.
    #[inline]
    pub fn stat(data: &'d Data, st: &'d StaticEntity) -> View<'a, 'd> {
        View { data, c: None, parts: None, spill: &crate::spill::NO_SPILL, world: None, status: None, extra: None, travel: None, world_entity: None,
            npc_extra: None, escort: None, player: None, fleet: None, mission: None, aggression: &[], haggles: &[],
            uuid: None, pilots: &[], st: Some(st) }
    }

    #[inline]
    pub fn movement(&self) -> Option<&'a MovementState> {
        match (self.c, self.st) {
            (Some(c), _) => c.movement.as_ref(),
            (None, Some(s)) => s.movement.as_ref(),
            _ => None,
        }
    }
    #[inline]
    pub fn create_time(&self) -> Option<f64> {
        match (self.c, self.st) {
            (Some(c), _) => c.create_time,
            (None, Some(s)) => s.create_time,
            _ => None,
        }
    }
    #[inline]
    pub fn kind(&self) -> Option<Kind> {
        self.c.map(|c| c.kind)
    }
}

/// The TS `entity.name` of a simulated entity, as string pieces.
/// `extra`: the entity's ProjectileExtra (a beam's wëap is held there).
fn entity_name<'a>(c: &Components, extra: Option<&ProjectileExtra>, data: &'a Data) -> [&'a str; 2] {
    match c.kind {
        // make_ship.ts: new Entity(shipData.name)
        Kind::Ship => [&data.ship_names[c.ship.expect("digest: a ship without Ship") as usize], ""],
        // projectile_plugin.ts buildProjectile: new Entity(this.data.name)
        Kind::Projectile => [&data.weapons[c.projectile.expect("digest: a projectile without a wëap") as usize].name, ""],
        Kind::Blast => match extra.and_then(|x| x.blast).expect("digest: a blast without BlastComponent").origin {
            // projectile_plugin.ts ProjectileBlastSystem
            crate::components::BlastOrigin::Weapon(w) => [&data.weapons[w as usize].name, " Blast"],
            // ship_explosion_plugin.ts
            crate::components::BlastOrigin::Ship(s) => [&data.ship_names[s as usize], " Explosion"],
        },
        // The planet's / singleton's / spawner's entity name (travel).
        Kind::World => panic!("digest: a world entity's name comes from its group (entity_name_of)"),
        // beam_plugin.ts BeamWeaponEntry.fire: new Entity().setName(this.data.name)
        Kind::Beam => [&data.weapons[extra.and_then(|x| x.beam)
            .expect("digest: a beam without BeamState").weapon as usize].name, ""],
        Kind::Removed => unreachable!("digest of a tombstone (inside a step)"),
    }
}

#[derive(Clone, Copy)]
enum Item {
    World(usize),
    Static(usize),
}

/// The full digest, in the shape of TS `SimulationHash`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Digest {
    /// As TS has it: without `turned_away`, which it does not know.
    pub hash: u32,
    pub entity_hash: u32,
    /// (name, hash) in SIMULATION_DIGEST_RESOURCES order.
    pub resources: Vec<(&'static str, u32)>,
    /// (uuid, hash) in sorted-uuid order.
    pub entities: Vec<(String, u32)>,
    /// `World::turned_away`: peer and uuid.
    pub turned_away: Vec<[String; 2]>,
}

/// The TS uuid string of `u` as up to five pieces, without allocating
/// (Data::format_uuid's string): a genesis name, or
/// `${instance}:${kind}:${n}`. `digits` holds the decimal count.
pub fn uuid_parts<'a>(data: &'a Data, u: Uuid, digits: &'a mut [u8; 10]) -> [&'a str; 5] {
    match u.kind() {
        crate::world::UuidKind::Genesis(i) => [&data.genesis_names[i as usize], "", "", "", ""],
        crate::world::UuidKind::Named(i) => [&data.names[crate::reused::NameNo(i)], "", "", "", ""],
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
            let num = std::str::from_utf8(&digits[k..]).expect("ascii digits");
            if data.instance.is_empty() {
                [data.kind_str(kind), ":", num, "", ""]
            } else {
                [&data.instance, ":", data.kind_str(kind), ":", num]
            }
        }
    }
}

/// Entities in hashWorld's order (sorted uuid strings, UTF-16 order =
/// byte order for the ASCII ids load_statics checks): the world's sorted by
/// `Data::uuid_cmp` (no allocation), merged with the statics (sorted once
/// at load).
fn sorted_items(w: &World, data: &Data) -> Vec<Item> {
    let mut digits = [0u8; 10];
    // Sort keys: the uuid's bytes, NUL-padded to 32 (the ids hold no NUL, so
    // padded byte order is string order). Longer ids fall back to uuid_cmp, and so does a room with
    // an astral character in one, whose bytes are in another order than its UTF-16.
    let mut keyed: Vec<([u8; 32], u32)> = Vec::with_capacity(w.entities.len());
    let mut short = !data.astral_uuids;
    for (i, e) in w.entities.iter().enumerate() {
        if e.c.kind == Kind::Removed {
            continue;
        }
        let mut key = [0u8; 32];
        let mut k = 0;
        for p in uuid_parts(data, e.uuid, &mut digits) {
            if k + p.len() > 32 {
                short = false;
                break;
            }
            key[k..k + p.len()].copy_from_slice(p.as_bytes());
            k += p.len();
        }
        keyed.push((key, i as u32));
    }
    if short {
        keyed.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    } else {
        keyed.sort_unstable_by(|a, b| data.uuid_cmp(w.entities[a.1 as usize].uuid, w.entities[b.1 as usize].uuid));
    }
    let statics = &data.static_entities;
    let mut items = Vec::with_capacity(keyed.len() + statics.len());
    let mut sj = 0;
    for (_, i) in keyed {
        let i = i as usize;
        let parts = uuid_parts(data, w.entities[i].uuid, &mut digits);
        while sj < statics.len()
            && statics[sj].uuid.bytes().cmp(parts.iter().flat_map(|p| p.bytes())) == std::cmp::Ordering::Less {
            items.push(Item::Static(sj));
            sj += 1;
        }
        items.push(Item::World(i));
    }
    items.extend((sj..statics.len()).map(Item::Static));
    items
}

fn view<'a, 'd: 'a>(w: &'a World, data: &'d Data, it: Item) -> View<'a, 'd> {
    match it {
        Item::World(i) => {
            let e = &w.entities[i];
            View { uuid: Some(e.uuid), ..View::entity(w, data, &e.c) }
        }
        Item::Static(j) => View::stat(data, &data.static_entities[j]),
    }
}

/// Launched from a bay (so nameless), if no longer one's fighter.
fn is_launched(v: &View) -> bool {
    v.escort.is_some_and(|s| s.launched)
}

/// The name that its mission gives an entity (the display bridge follows this alone of the mission's state).
pub fn mission_name(v: &View) -> Option<crate::reused::MissionText> {
    v.mission?.ship?.name
}

/// The entity name of a mission's ship that has one of its own.
fn mission_ship_name<'d>(v: &View<'_, 'd>) -> Option<&'d str> {
    Some(v.data.missions.string(mission_name(v)?))
}

/// The TS `entity.name` of any entity, as two pieces; None = no name.
pub fn name_parts<'d>(v: &View<'_, 'd>) -> Option<[&'d str; 2]> {
    match (v.c, v.st) {
        (Some(c), _) if c.kind == Kind::World => crate::systems::travel::world_entity_name(v),
        // bay_plugin.ts makeShip: new Entity(), no name.
        (Some(_), _) if is_launched(v) => None,
        (Some(_), _) if v.escort.is_some_and(|s| s.name.is_some()) => Some([v.data.missions.string(v.escort.unwrap().name.unwrap()), ""]),
        // A përs flies under its own name (spawnPers).
        (Some(_), _) if v.travel.is_some_and(|t| t.pers.is_some()) =>
            Some([&v.data.encounters.pers[v.travel.unwrap().pers.unwrap() as usize].name, ""]),
        (Some(_), _) if v.travel.is_some_and(|t| t.person.is_some()) => Some([v.data.missions.string(v.travel?.person?.name), ""]),
        // A mission's ship under the name the mission gives it
        // (mission_ship_spawn.ts).
        (Some(_), _) if mission_ship_name(v).is_some() => Some([mission_ship_name(v).unwrap(), ""]),
        (Some(c), _) => Some(entity_name(c, v.extra, v.data)),
        (None, Some(s)) => s.name.as_deref().map(|n| [n, ""]),
        _ => None,
    }
}

/// hashWorld's per-entity mix inputs (from FNV_OFFSET): the name, the
/// component count, then each component's name and encoded value.
fn entity_mix<'d, M: Mixer + Sink<'d>>(v: &View<'_, 'd>, m: &mut M) {
    let name = name_parts(v);
    match name {
        Some(parts) => {
            m.mix(0x10);
            m.mix_string_parts(&parts);
        }
        None => m.mix(0x11),
    }
    m.mix_u32(components::count(v));
    components::encode_all(v, m);
}

/// hashWorld's per-entity hash (one chain; `digest_impl` uses lanes).
pub fn entity_hash(v: &View) -> u32 {
    let mut h = Fnv(FNV_OFFSET);
    entity_mix(v, &mut h);
    h.0
}

fn resource_hash(name: &str, w: &World) -> u32 {
    let mut h = Fnv(FNV_OFFSET);
    h.mix_string(name);
    match name {
        "time" => {
            // `{...time}`: nova_ecs time_plugin.ts Time, keys sorted.
            h.obj();
            h.key("delta_ms");
            h.num(w.time.delta_ms);
            h.key("delta_s");
            h.num(w.time.delta_s);
            h.key("frame");
            h.num(w.time.frame);
            h.key("time");
            h.num(w.time.time);
            h.end();
        }
        "random" => {
            // Random.getState(): the four sfc32 words.
            let s = w.rng.state();
            h.arr(4);
            for x in s {
                h.num(x as f64);
            }
        }
        "idFactory" => h.num(w.id_counter as f64),
        _ => unreachable!(),
    }
    h.0
}

/// Digest checkpoints of a parity run of `last` ticks: genesis, every
/// `DIGEST_EVERY` ticks (the game hashes every 60), and the last tick
/// (ts_harness/digest.mjs `isCheckpoint` must agree).
/// `every` overrides the interval (`--digest-every N`, e.g. 1 for a dense
/// check).
pub const DIGEST_EVERY: u64 = 60;
pub fn is_checkpoint(tick: u64, last: u64, every: u64) -> bool {
    tick % every == 0 || tick == last
}

/// TEST ONLY (`nova_sim run --perturb-digest T`, rust/digest_perturb.sh):
/// nudges one value the trace does not cover (the first ship's
/// JammingComponent[0], by one ulp) to prove the digest catches it.
/// Returns what it changed.
pub fn perturb_for_test(w: &mut World, data: &Data) -> String {
    for e in &w.entities {
        if let (Kind::Ship, Some(slot)) = (e.c.kind, e.c.parts) {
            if let Some(j) = w.ship_parts.get_mut(slot).jamming.as_mut() {
                j[0] = f64::from_bits(j[0].to_bits() + 1);
                return format!("{} JammingComponent[0] += 1 ulp", data.format_uuid(e.uuid));
            }
        }
    }
    panic!("perturb_for_test: no ship with a JammingComponent");
}

/// snapshot_policies.ts SIMULATION_RESOURCES, in digest order.
pub const RESOURCES: [&str; 3] = ["time", "random", "idFactory"];

struct Scratch {
    buf: MixBuf,
    offs: Vec<usize>,
    hashes: Vec<u32>,
}

thread_local! {
    static SCRATCH: std::cell::RefCell<Scratch> = std::cell::RefCell::new(
        Scratch { buf: MixBuf::default(), offs: Vec::new(), hashes: Vec::new() });
}

fn digest_impl(w: &World, data: &Data, mut on_entity: impl FnMut(&[&str], u32)) -> (u32, u32, [u32; 3]) {
    let items = sorted_items(w, data);
    let mut combined = Fnv(FNV_OFFSET);
    SCRATCH.with(|sc| {
        let sc = &mut *sc.borrow_mut();
        sc.buf.0.clear();
        sc.offs.clear();
        for &it in &items {
            sc.offs.push(sc.buf.0.len());
            entity_mix(&view(w, data, it), &mut sc.buf);
        }
        sc.offs.push(sc.buf.0.len());
        hash_lanes(&sc.buf.0, &sc.offs, &mut sc.hashes);
        let mut digits = [0u8; 10];
        for (&it, &h) in items.iter().zip(&sc.hashes) {
            let parts: [&str; 5] = match it {
                Item::World(i) => uuid_parts(data, w.entities[i].uuid, &mut digits),
                Item::Static(j) => [&data.static_entities[j].uuid, "", "", "", ""],
            };
            combined.mix_string_parts(&parts);
            combined.mix_u32(h);
            on_entity(&parts, h);
        }
    });
    let mut sim = Fnv(FNV_OFFSET);
    sim.mix_u32(combined.0);
    let mut rh = [0u32; 3];
    for (k, name) in RESOURCES.iter().enumerate() {
        rh[k] = resource_hash(name, w);
        sim.mix_string(name);
        sim.mix_u32(rh[k]);
    }
    (sim.0, combined.0, rh)
}

/// TS `hashSimulationState(world).hash` as a number; while the room remembers ships that it turned away
/// (`World::turned_away`), which TS does not know, with them.
#[inline]
pub fn digest(w: &World, data: &Data) -> u32 {
    at_the_end(w);
    digest_between_inputs(w, data)
}

/// `digest` of a world to which some inputs of a tick have been applied, whose events still wait for the step (for `nova_sim run
/// --inputs-told`; TS's hash does not have them either).
pub fn digest_between_inputs(w: &World, data: &Data) -> u32 {
    let mut h = Fnv(digest_impl(w, data, |_, _| {}).0);
    if !w.turned_away.is_empty() {
        h.mix_string("turnedAway");
        for [peer, ship] in turned_away(w, data) {
            h.str(&peer);
            h.str(&ship);
        }
    }
    h.0
}

/// Every digest but `digest_between_inputs` is of a tick's end.
#[inline]
fn at_the_end(w: &World) {
    debug_assert!(w.events.is_empty(), "digest inside a step");
}

fn turned_away(w: &World, data: &Data) -> Vec<[String; 2]> {
    w.turned_away.iter().map(|t| [data.player.peers[t.peer].clone(), data.format_uuid(t.ship)]).collect()
}

/// TS `hashSimulationState(world)`, with the per-entity and per-resource
/// hashes.
pub fn digest_full(w: &World, data: &Data) -> Digest {
    at_the_end(w);
    let mut entities = Vec::with_capacity(w.entities.len() + data.static_entities.len());
    let (hash, entity_hash, rh) = digest_impl(w, data, |u, h| entities.push((u.concat(), h)));
    Digest { hash, entity_hash, resources: RESOURCES.iter().copied().zip(rh).collect(), entities, turned_away: turned_away(w, data) }
}

/// One JSON line in the shape of ts_harness/digest.mjs `digestLine`.
pub fn digest_line(w: &World, data: &Data, tick: u64) -> String {
    let d = digest_full(w, data);
    let mut out = String::with_capacity(64 + 40 * d.entities.len());
    let _ = write!(out, "{{\"tick\":{},\"hash\":\"{:08x}\",\"entityHash\":\"{:08x}\",\"resources\":{{",
        tick, d.hash, d.entity_hash);
    for (k, (n, h)) in d.resources.iter().enumerate() {
        let _ = write!(out, "{}\"{}\":\"{:08x}\"", if k > 0 { "," } else { "" }, n, h);
    }
    out.push_str("},\"entities\":{");
    for (k, (u, h)) in d.entities.iter().enumerate() {
        let _ = write!(out, "{}{}:\"{:08x}\"", if k > 0 { "," } else { "" }, crate::trace::json_str(u), h);
    }
    out.push('}');
    if !d.turned_away.is_empty() {
        let _ = write!(out, ",\"turnedAway\":{}", serde_json::to_string(&d.turned_away).expect("strings"));
    }
    out.push('}');
    out
}

/// The token dump in the shape of ts_harness/digest.mjs `digestTokens`
/// (`{entities: [{uuid, name, comps: [{name, tokens}]}], resources}`).
pub fn digest_tokens(w: &World, data: &Data) -> String {
    at_the_end(w);
    let mut out = String::from("{\"entities\":[");
    for (k, it) in sorted_items(w, data).into_iter().enumerate() {
        let v = view(w, data, it);
        let (uuid, name) = match it {
            Item::World(i) => (data.format_uuid(w.entities[i].uuid), name_parts(&v).map(|p| p.concat())),
            Item::Static(j) => (data.static_entities[j].uuid.clone(), data.static_entities[j].name.clone()),
        };
        let _ = write!(out, "{}{{\"uuid\":{},\"name\":{},\"comps\":[", if k > 0 { "," } else { "" },
            crate::trace::json_str(&uuid), name.map(|n| crate::trace::json_str(&n)).unwrap_or("null".into()));
        let mut first = true;
        components::for_each_present(&v, |cname, enc| {
            let mut t = TokenSink::default();
            enc(&v, &mut t);
            let _ = write!(out, "{}{{\"name\":\"{}\",\"tokens\":[{}]}}", if first { "" } else { "," }, cname, t.out);
            first = false;
        });
        out.push_str("]}");
    }
    out.push_str("],\"resources\":[");
    for (k, name) in RESOURCES.iter().enumerate() {
        let mut t = TokenSink::default();
        resource_tokens(name, w, &mut t);
        let _ = write!(out, "{}{{\"name\":\"{}\",\"tokens\":[{}]}}", if k > 0 { "," } else { "" }, name, t.out);
    }
    out.push_str("]}");
    out
}

fn resource_tokens(name: &str, w: &World, t: &mut TokenSink) {
    match name {
        "time" => {
            t.obj();
            t.key("delta_ms"); t.num(w.time.delta_ms);
            t.key("delta_s"); t.num(w.time.delta_s);
            t.key("frame"); t.num(w.time.frame);
            t.key("time"); t.num(w.time.time);
            t.end();
        }
        "random" => { t.arr(4); for x in w.rng.state() { t.num(x as f64); } }
        _ => t.num(w.id_counter as f64),
    }
}

// ------------------------------------------------------------ loading

/// Parses the bundle's `statics` (entities the trace schema does not
/// cover: planets, the singleton). Fails on any component `components.rs`
/// cannot encode for a static entity, and on a component that some system
/// of the slice would act on (they are frozen at genesis).
pub fn load_statics(b: &Value, data: &mut Data) -> Result<(), String> {
    let Some(arr) = b.get("statics") else {
        return Err("bundle has no `statics` (re-run ts_harness/run_scene.mjs)".into());
    };
    for s in arr.as_array().ok_or("statics: expected an array")? {
        let uuid = s["uuid"].as_str().ok_or("statics: uuid")?.to_string();
        let mut st = StaticEntity { uuid: uuid.clone(), name: s["name"].as_str().map(|n| n.to_string()),
            ..Default::default() };
        let comps = s["components"].as_object().ok_or("statics: components")?;
        for (name, v) in comps {
            match name.as_str() {
                "MovementState" => st.movement = Some(crate::scene::parse_movement_state(v)?),
                "ProjectileFireTime" => st.create_time = Some(v.as_f64().ok_or("static ProjectileFireTime")?),
                "Planet" => st.planet = Some(v["id"].as_str().ok_or("Planet.id")?.to_string()),
                "PlanetData" => st.planet_data = Some(v["id"].as_str().ok_or("PlanetData.id")?.to_string()),
                "MultiplayerData" => st.multiplayer_owner =
                    Some(v["owner"].as_str().ok_or("MultiplayerData.owner")?.to_string()),
                // Components the TS world holds on these entities that the
                // serializer does not register (not hashed) and no system of
                // the slice reads.
                n if STATIC_UNHASHED.contains(&n) => {}
                other => return Err(format!("unsupported: static (untraced) entity {} has component {} \
                    (the digest cannot encode it on a non-simulated entity, or a system of the slice \
                    would act on it)", uuid, other)),
            }
        }
        data.static_entities.push(st);
    }
    // hashWorld's order (sorted_items merges the world's entities into it).
    data.static_entities.sort_by(|a, b| a.uuid.cmp(&b.uuid));
    for n in data.genesis_names.iter().chain(data.static_entities.iter().map(|s| &s.uuid)) {
        if !n.is_ascii() {
            return Err(format!("entity uuid {:?} is not ASCII (Data::uuid_cmp orders bytes, the TS \
                orders UTF-16 code units)", n));
        }
    }
    Ok(())
}

/// Unregistered (never hashed) components on the statics that no system of
/// the slice acts on: the singleton's marker (nova_ecs world.ts).
const STATIC_UNHASHED: &[&str] = &["SingletonComponent"];

/// Parses the static fields of a genesis WeaponState (see
/// `WeaponStateStatic`) and interns them in `data.weapon_state_statics`.
pub fn intern_weapon_state_static(s: &Value, missing: Option<crate::reused::GoneNo>, data: &mut Data) -> Result<crate::reused::StaticNo, String> {
    const KNOWN: &[&str] = &["count", "firing", "fireGroup", "lastFired", "target", "reach",
        "subReach", "suicideReach", "turreted", "ammoOutfits"];
    if let Some(o) = s.as_object() {
        for k in o.keys() {
            if !KNOWN.contains(&k.as_str()) {
                return Err(format!("WeaponState key {:?} is unknown to the digest (components.rs)", k));
            }
        }
    }
    let mut st = WeaponStateStatic {
        ammo: None,
        missing,
        fire_group: s["fireGroup"].as_str().filter(|g| !["primary", "secondary", "pointDefense"].contains(g)).map(Into::into),
        reach: s["reach"].as_f64(),
        sub_reach: s["subReach"].as_f64(),
        // (Of a bay: Infinity.)
        suicide_reach: s.get("suicideReach").map(crate::scene::special_num).transpose()?,
        turreted: s["turreted"].as_bool(),
        ammo_outfits: match &s["ammoOutfits"] {
            Value::Null => None,
            Value::Array(a) => Some(a.iter().map(|x| x.as_str().map(|s| s.to_string())
                .ok_or("ammoOutfits entry")).collect::<Result<_, _>>()?),
            other => return Err(format!("ammoOutfits: {}", other)),
        },
    };
    st.ammo = st.ammo_outfits.as_ref().map(|a| a.iter().filter_map(|id| data.outfits.iter().position(|o| o.id == *id)).map(|o| o as u16).collect());
    Ok(data.weapon_state_statics.number(st))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_matches_ts_fnv1a() {
        // world_hash.ts fnv1a('hello') (FNV-1a 32 of the code units).
        let mut h = Fnv(FNV_OFFSET);
        for b in b"hello" { h.mix(*b as u32); }
        assert_eq!(h.0, 0x4f9f2cab);
    }

    /// hashWorld sorts the uuids as JS does, where a character above U+FFFF is before one at the end of those below.
    #[test]
    fn entities_go_in_the_order_of_js() {
        for names in [["a", "b"], ["\u{1f600}", "\u{ff61}"]] {
            let mut data = Data::default();
            let mut w = World::new(crate::world::Time::default(), 16.0, detmath::Random::new(1), 0, 0);
            for n in names.iter().rev() {
                w.insert(data.intern(n), Components::new(Kind::World));
            }
            let order: Vec<_> = sorted_items(&w, &data).iter().map(|i| match i { Item::World(k) => data.format_uuid(w.entities[*k].uuid), Item::Static(_) => unreachable!() }).collect();
            assert_eq!(order, names);
        }
    }

    #[test]
    fn strings_mix_utf16_code_units() {
        let mut a = Fnv(FNV_OFFSET);
        a.mix_string("wëap");
        let mut b = Fnv(FNV_OFFSET);
        b.mix_u32(4);
        for u in [0x77u32, 0xeb, 0x61, 0x70] { b.mix(u); }
        assert_eq!(a, b);
        let mut c = Fnv(FNV_OFFSET);
        c.mix_string_parts(&["w", "ëap"]);
        assert_eq!(a, c);
    }

    #[test]
    fn lanes_equal_one_chain() {
        let mut rng = detmath::Random::new(7);
        let mut buf = MixBuf::default();
        let mut offs = vec![0];
        for n in 0..23 {
            for _ in 0..(rng.next() * 40.0) as usize + n {
                buf.mix((rng.next() * 65535.0) as u32);
            }
            offs.push(buf.0.len());
        }
        let mut out = Vec::new();
        hash_lanes(&buf.0, &offs, &mut out);
        for k in 0..offs.len() - 1 {
            let mut h = Fnv(FNV_OFFSET);
            for &v in &buf.0[offs[k]..offs[k + 1]] {
                h.mix(v as u32);
            }
            assert_eq!(out[k], h.0, "entity {}", k);
        }
    }

    /// A two-ship world built by hand (no bundle).
    fn tiny() -> (World, Data) {
        use crate::components::*;
        use crate::math::{Angle, Position, Vec2};
        let mut data = Data { instance: "nova:128".into(), ..Default::default() };
        data.edit().ship_ids = vec!["nova:128".into()];
        data.edit().ship_names = vec!["Test Hull".into()];
        data.genesis_names = vec!["ship0".into(), "ship1".into()];
        data.static_entities.push(StaticEntity { uuid: "singleton".into(), name: Some("singleton".into()),
            ..Default::default() });
        let mut w = World::new(Default::default(), 1000.0 / 60.0, detmath::Random::new(1), 0, 0);
        for g in 0..2 {
            let mut c = Components::new(Kind::Ship);
            c.ship = Some(0);
            c.death_ai = true;
            c.movement = Some(MovementState::new(
                Position::new(10.0 * g as f64, 0.0), Vec2::new(1.0, 2.0),
                Angle::new(0.5), 0.0, false, 0.0,
                TurnTo::Absent, None, None,
            ));
            let parts = ShipParts { jamming: Some([0.0; 4]), ..ShipParts::EMPTY };
            w.insert_with_parts(Uuid::Genesis(g), c, parts);
        }
        (w, data)
    }

    #[test]
    fn perturbation_and_turn_to_null_change_the_digest() {
        let (mut w, data) = tiny();
        let base = digest_full(&w, &data);
        assert_eq!(base.hash, digest(&w, &data));
        assert_eq!(base.entities.iter().map(|e| e.0.as_str()).collect::<Vec<_>>(),
            ["ship0", "ship1", "singleton"]);
        // The lanes path equals the one-chain entity hash.
        let v = View::entity(&w, &data, &w.entities[1].c);
        assert_eq!(entity_hash(&v), base.entities[1].1);
        perturb_for_test(&mut w, &data);
        let p = digest_full(&w, &data);
        assert_ne!(p.hash, base.hash);
        assert_ne!(p.entities[0].1, base.entities[0].1, "ship0 was perturbed");
        assert_eq!(p.entities[1], base.entities[1]);
        let (mut w, data) = tiny();
        w.entities[1].c.movement.as_mut().unwrap().set_turn_to_val(crate::components::TurnTo::Null);
        let n = digest_full(&w, &data);
        assert_ne!(n.entities[1].1, base.entities[1].1, "turnTo null hashes unlike absent");
        assert_eq!(n.entities[0], base.entities[0]);
    }

    #[test]
    fn token_dump_keys_are_sorted() {
        // TokenSink asserts sorted keys; the dump must also parse as JSON.
        let (w, data) = tiny();
        let t = digest_tokens(&w, &data);
        let v: Value = serde_json::from_str(&t).unwrap();
        assert_eq!(v["entities"][0]["comps"].as_array().unwrap().len(), 5);
    }

    #[test]
    fn numbers_canonicalize_nan_and_keep_signed_zero() {
        let h = |n: f64| { let mut f = Fnv(FNV_OFFSET); f.num(n); f.0 };
        assert_eq!(h(f64::NAN), h(f64::from_bits(0x7ff8_0000_0000_0001)));
        assert_ne!(h(0.0), h(-0.0));
    }
}
