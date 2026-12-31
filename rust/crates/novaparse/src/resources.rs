//! Ports of the novaparse resource_parsers/*_resource.ts constructors, for
//! the resource types the Ship, Weapon and Outfit records depend on (and
//! the fields the flag / control-bit namespacing scans). Each constructor
//! reads exactly as the TS one does, including Reader fallbacks for
//! truncated data, and fails exactly where the TS constructor throws (the
//! loader then drops that resource, as readNovaFile does).

use crate::reader::Reader;
use resource_fork::decode_macroman;

pub type CtorResult<T> = Result<T, String>;

/// A resource constructor: (id, data) -> resource. `data` is None where the
/// TS Resource.data is undefined.
pub trait Construct: Sized {
    fn construct(id: i16, data: Option<&[u8]>) -> CtorResult<Self>;
}

/// TS `new Reader(this.data)` throws a TypeError on undefined data.
fn need(data: Option<&[u8]>) -> CtorResult<&[u8]> {
    data.ok_or_else(|| "TypeError: Cannot read properties of undefined (reading 'byteLength')".to_string())
}

#[derive(Debug, Clone, Copy)]
pub struct ShipWeap {
    pub id: i32,
    pub count: i32,
    pub ammo: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct ShipOutfit {
    pub id: i32,
    pub count: i32,
}

/// ship_resource.ts
#[derive(Debug, Clone)]
pub struct ShipRes {
    pub pict_id: i32,
    pub target_pict_id: i32,
    pub desc_id: i32,
    pub cargo_space: i32,
    pub shield: i32,
    pub acceleration: i32,
    pub speed: i32,
    pub turn_rate: i32,
    pub energy: i32,
    pub free_space: i32,
    pub armor: i32,
    pub shield_recharge: i32,
    pub weapons: Vec<ShipWeap>,
    pub max_guns: i32,
    pub max_turrets: i32,
    pub tech_level: i32,
    pub cost: i64,
    pub death_delay: i32,
    pub armor_recharge: i32,
    pub initial_explosion: Option<i32>,
    pub final_explosion: Option<i32>,
    pub final_explosion_sparks: bool,
    pub display_order: i32,
    pub mass: i32,
    pub length: i32,
    pub inherent_ai: i32,
    pub crew: i32,
    pub strength: i32,
    pub inherent_govt: i32,
    pub flags_n: i32,
    pub pod_count: i32,
    pub outfits: Vec<ShipOutfit>,
    pub energy_recharge: i32,
    pub skill_variation: i32,
    pub flags2_n: i32,
    pub availability_ncb: String,
    pub appear_on: String,
    pub on_purchase: String,
    pub deionize: i32,
    pub ionization: i32,
    pub key_carried: i32,
    pub contribute: u64,
    pub require: u64,
    pub buy_random: i32,
    pub hire_random: i32,
    pub on_capture: String,
    pub on_retire: String,
    pub short_name: String,
    pub comm_name: String,
    pub long_name: String,
    pub movie_file: String,
    pub subtitle: String,
    pub flags3_n: i32,
    pub escort_upgrade_ship: i32,
    pub escort_upgrade_cost: i64,
    pub escort_sell_value: i64,
    pub escort_type: i32,
}

impl Construct for ShipRes {
    fn construct(id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let id = id as i32;
        let cargo_space = r.int16(0);
        let shield = r.int16(0);
        let acceleration = r.int16(0);
        let speed = r.int16(0);
        let turn_rate = r.int16(0);
        let energy = r.int16(0);
        let free_space = r.int16(0);
        let armor = r.int16(0);
        let shield_recharge = r.int16(0);
        let mut weapon_ids: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let mut weapon_counts: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let mut weapon_ammo: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let max_guns = r.int16(0);
        let max_turrets = r.int16(0);
        let tech_level = r.int16(0);
        let cost = r.int32(0);
        let death_delay = r.int16(0);
        let armor_recharge = r.int16(0);
        let maybe_boom = |n: i32| if n == -1 { None } else { Some(n + 128) };
        let initial_explosion = maybe_boom(r.int16(-1));
        let mut final_explosion = r.int16(-1);
        let final_explosion_sparks = final_explosion >= 1000;
        if final_explosion_sparks {
            final_explosion -= 1000;
        }
        let final_explosion = maybe_boom(final_explosion);
        let display_order = r.int16(0);
        let mass = r.int16(0);
        let length = r.int16(0);
        let inherent_ai = r.int16(0);
        let crew = r.int16(0);
        let strength = r.int16(0);
        let inherent_govt = r.int16(-1);
        let flags_n = r.uint16(0);
        let pod_count = r.int16(0);
        let mut outfit_ids: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let mut outfit_counts: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let energy_recharge = r.int16(0);
        let skill_variation = r.int16(0);
        let flags2_n = r.uint16(0);
        let contribute = r.uint64(0);
        let availability_ncb = r.string(0xff);
        let appear_on = r.string(0xff);
        let on_purchase = r.string(0x100);
        let deionize = r.int16(0);
        let ionization = r.int16(0);
        let key_carried = r.int16(-1);
        outfit_ids.extend((0..4).map(|_| r.int16(-1)).collect::<Vec<_>>());
        outfit_counts.extend((0..4).map(|_| r.int16(0)).collect::<Vec<_>>());
        let mut outfits = Vec::new();
        for i in 0..outfit_ids.len() {
            if outfit_ids[i] >= 128 {
                outfits.push(ShipOutfit { id: outfit_ids[i], count: outfit_counts[i] });
            }
        }
        let require = r.uint64(0);
        let buy_random = r.int16(0);
        let hire_random = r.int16(0);
        r.skip(0x44);
        let on_capture = r.string(0xff);
        let on_retire = r.string(0xff);
        let short_name = r.string(0x40);
        let comm_name = r.string(0x20);
        let long_name = r.string(0x80);
        let movie_file = r.string(0x20);
        weapon_ids.extend((0..4).map(|_| r.int16(-1)).collect::<Vec<_>>());
        weapon_counts.extend((0..4).map(|_| r.int16(0)).collect::<Vec<_>>());
        weapon_ammo.extend((0..4).map(|_| r.int16(0)).collect::<Vec<_>>());
        let mut weapons = Vec::new();
        for i in 0..weapon_ids.len() {
            if weapon_ids[i] >= 128 {
                weapons.push(ShipWeap { id: weapon_ids[i], count: weapon_counts[i], ammo: weapon_ammo[i] });
            }
        }
        let subtitle = r.string(0x40);
        let flags3_n = r.uint16(0);
        let escort_upgrade_ship = r.int16(-1);
        let escort_upgrade_cost = r.int32(0);
        let escort_sell_value = r.int32(0);
        let escort_type = r.int16(-1);
        Ok(ShipRes {
            pict_id: id - 128 + 5000,
            target_pict_id: id - 128 + 3000,
            desc_id: id - 128 + 13000,
            cargo_space,
            shield,
            acceleration,
            speed,
            turn_rate,
            energy,
            free_space,
            armor,
            shield_recharge,
            weapons,
            max_guns,
            max_turrets,
            tech_level,
            cost,
            death_delay,
            armor_recharge,
            initial_explosion,
            final_explosion,
            final_explosion_sparks,
            display_order,
            mass,
            length,
            inherent_ai,
            crew,
            strength,
            inherent_govt,
            flags_n,
            pod_count,
            outfits,
            energy_recharge,
            skill_variation,
            flags2_n,
            availability_ncb,
            appear_on,
            on_purchase,
            deionize,
            ionization,
            key_carried,
            contribute,
            require,
            buy_random,
            hire_random,
            on_capture,
            on_retire,
            short_name,
            comm_name,
            long_name,
            movie_file,
            subtitle,
            flags3_n,
            escort_upgrade_ship,
            escort_upgrade_cost,
            escort_sell_value,
            escort_type,
        })
    }
}

/// An outfit function value: number or boolean (outf_resource.ts OutfitFunction).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FnVal {
    Num(i32),
    Bool(bool),
}

/// outf_resource.ts modFunction
fn mod_function(mod_type: i32, mod_val: i32) -> Option<(&'static str, FnVal)> {
    use FnVal::*;
    let v = Num(mod_val);
    let t = Bool(true);
    Some(match mod_type {
        1 => ("weapon", v),
        2 => ("freeCargo", v),
        3 => ("ammunition", v),
        4 => ("shield", v),
        5 => ("shieldRecharge", v),
        6 => ("armor", v),
        7 => ("acceleration", v),
        8 => ("speed", v),
        9 => ("turnRate", v),
        11 => ("escape pod", t),
        12 => ("energy", v),
        13 => ("density scanner", t),
        14 => ("IFF", t),
        15 => ("afterburner", v),
        16 => ("map", v),
        17 => ("cloak", v),
        18 => ("energyRecharge", v),
        19 => ("auto refuel", t),
        20 => ("auto eject", t),
        21 => ("clean legal record", v),
        22 => ("hyperspace speed mod", v),
        23 => ("hyperspace dist mod", v),
        24 => ("interference mod", v),
        25 => ("marines", v),
        27 => ("increase maximum", v),
        28 => ("murk modifier", v),
        29 => ("armorRecharge", v),
        30 => ("cloak scanner", v),
        31 => ("mining scoop", t),
        32 => ("multi-jump", v),
        33 => ("jam 1", v),
        34 => ("jam 2", v),
        35 => ("jam 3", v),
        36 => ("jam 4", v),
        37 => ("fast jump", t),
        38 => ("inertial damper", t),
        39 => ("deionize", v),
        40 => ("ionization", v),
        41 => ("gravity resistance", t),
        42 => ("deadly stellar resistance", t),
        43 => ("paint", v),
        44 => ("reinforcement inhibitor", v),
        45 => ("maxGuns", v),
        46 => ("maxTurrets", v),
        47 => ("bomb", v),
        48 => ("iff scrambler", v),
        49 => ("repair system", t),
        50 => ("nonlethal bomb", v),
        _ => return None,
    })
}

/// outf_resource.ts
#[derive(Debug, Clone)]
pub struct OutfRes {
    pub display_weight: i32,
    pub mass: i32,
    pub tech_level: i32,
    pub max: i32,
    pub flags: i32,
    pub cost: i64,
    pub functions: Vec<(&'static str, FnVal)>,
    pub contribute: u64,
    pub require: u64,
    pub availability: String,
    pub on_purchase: String,
    pub on_sell: String,
    pub outfitter_name: String,
    pub lc_name: String,
    pub lc_plural: String,
    pub item_class: i32,
    pub scan_mask: i32,
    pub available_random: i32,
    pub require_bits_apply_to: i32,
    pub pict_id: i32,
    pub desc_id: i32,
}

impl Construct for OutfRes {
    fn construct(id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let display_weight = r.int16(0);
        let mass = r.int16(0);
        let tech_level = r.int16(0);
        let mut mod_types = vec![r.int16(-1)];
        let mut mod_vals = vec![r.int16(0)];
        let max = r.int16(0);
        let flags = r.uint16(0);
        let cost = r.int32(0);
        for _ in 0..3 {
            mod_types.push(r.int16(-1));
            mod_vals.push(r.int16(0));
        }
        let functions = mod_types.iter().zip(mod_vals.iter()).filter_map(|(&t, &v)| mod_function(t, v)).collect();
        let contribute = r.uint64(0);
        let require = r.uint64(0);
        let availability = r.string(0xff);
        let on_purchase = r.string(0xff);
        let on_sell = r.string(0xff);
        let outfitter_name = r.string(0x40);
        let lc_name = r.string(0x40);
        let lc_plural = r.string(0x41);
        let item_class = r.int16(0);
        let scan_mask = r.uint16(0);
        let available_random = r.int16(0);
        let require_bits_apply_to = r.int16(-1);
        let id = id as i32;
        Ok(OutfRes {
            display_weight,
            mass,
            tech_level,
            max,
            flags,
            cost,
            functions,
            contribute,
            require,
            availability,
            on_purchase,
            on_sell,
            outfitter_name,
            lc_name,
            lc_plural,
            item_class,
            scan_mask,
            available_random,
            require_bits_apply_to,
            pict_id: id - 128 + 6000,
            desc_id: id - 128 + 3000,
        })
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Particles {
    pub count: i32,
    pub velocity: i32,
    pub life_min: i32,
    pub life_max: i32,
    pub color: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct Submunition {
    pub count: i32,
    pub id: i32,
    pub theta: i32,
    pub limit: i32,
    pub fire_at_nearest: bool,
    pub sub_if_expire: bool,
}

/// weap_resource.ts
#[derive(Debug, Clone)]
pub struct WeapRes {
    pub reload: i32,
    pub duration: i32,
    pub armor_damage: i32,
    pub shield_damage: i32,
    pub guidance_n: i32,
    pub guidance: &'static str,
    pub speed: i32,
    pub ammo_type: i32,
    pub graphic: Option<i32>,
    pub accuracy: i32,
    pub fires_at_fixed_angle: bool,
    pub sound: Option<i32>,
    pub impact: i32,
    pub explosion: Option<i32>,
    pub explosion128sparks: bool,
    pub prox_radius: i32,
    pub blast_radius: i32,
    pub flags: i32,
    pub spin_shots: bool,
    pub fire_group: &'static str,
    pub dont_fire_at_fast_ships: bool,
    pub loop_sound: bool,
    pub pass_through_shields: bool,
    pub fire_simultaneously: bool,
    pub vulnerable_to_pd: bool,
    pub hits_firing_ship: bool,
    pub blind_front: bool,
    pub blind_side: bool,
    pub blind_back: bool,
    pub flak: bool,
    pub pass_over_asteroids: bool,
    pub decoyed_by_asteroids: bool,
    pub confused_by_interference: bool,
    pub turns_away_if_jammed: bool,
    pub cant_fire_while_ionized: bool,
    pub attack_parent_if_jammed: bool,
    pub decay: i32,
    pub trail_particles: Particles,
    pub beam_length: i32,
    pub beam_width: i32,
    pub spin_rate: i32,
    pub corona_falloff: i32,
    pub beam_color: i64,
    pub corona_color: i64,
    pub lightning_density: i32,
    pub lightning_amplitude: i32,
    pub prox_safety: i32,
    pub prox_hit_all: bool,
    pub submunition: Option<Submunition>,
    pub npc_cant_use: bool,
    pub use_firing_animation: bool,
    pub planet_type: bool,
    pub disable_only: bool,
    pub fire_while_cloaked: bool,
    pub asteroid_miner: bool,
    pub ionization: i32,
    pub hit_particles: Particles,
    pub exit_type: &'static str,
    pub burst_count: i32,
    pub burst_reload: i32,
    pub jam_vuln: [i32; 4],
    pub one_ammo_per_burst: bool,
    pub translucent: bool,
    pub cant_fire_until_shot_expires: bool,
    pub fires_from_closest_to_target: bool,
    pub exclusive: bool,
    pub durability: i32,
    pub turn_rate: i32,
    pub max_ammo: i32,
    pub ionize_color: i64,
}

/// weap_resource.ts color32: undo Nova's inverted alpha byte.
fn color32(raw: i64) -> i64 {
    let inverted_alpha = (raw >> 24) & 0xff;
    let a_correction = 0xff00_0000_i64 - inverted_alpha * 0x0200_0000;
    raw + a_correction
}

impl Construct for WeapRes {
    fn construct(id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let maybe_null = |n: i32, add: i32| if n == -1 { None } else { Some(n + add) };
        let reload = r.int16(0);
        let duration = r.int16(0);
        let armor_damage = r.int16(0);
        let shield_damage = r.int16(0);
        let mut fire_group: Option<&'static str> = None;
        let guidance_n = r.int16(0);
        let guidance = match guidance_n {
            -1 => "unguided",
            0 => "beam",
            1 => "guided",
            3 => "beamTurret",
            4 => "turret",
            5 => "freefallBomb",
            6 => "rocket",
            7 => "frontQuadrant",
            8 => "rearQuadrant",
            9 => {
                fire_group = Some("pointDefense");
                "pointDefense"
            }
            10 => {
                fire_group = Some("pointDefense");
                "pointDefenseBeam"
            }
            99 => "bay",
            _ => {
                eprintln!("wëap {} has unknown guidance type {}; treating as unguided", id, guidance_n);
                "unguided"
            }
        };
        let speed = r.int16(0);
        let ammo_type = r.int16(0);
        let graphic = maybe_null(r.int16(0), 3000);
        let accuracy_raw = r.int16(0);
        let fires_at_fixed_angle = accuracy_raw < 0;
        let accuracy = accuracy_raw.abs();
        let sound = maybe_null(r.int16(0), 200);
        let mut impact = r.int16(0);
        let mut explosion = maybe_null(r.int16(0), 128);
        let mut explosion128sparks = false;
        if let Some(e) = explosion {
            explosion128sparks = e >= 1128;
            if e >= 1128 {
                explosion = Some(e - 1000);
            }
        }
        let mut prox_radius = r.int16(0);
        let mut blast_radius = r.int16(0);
        let flags = r.uint16(0);
        let spin_shots = (flags & 0x1) > 0;
        let fire_group = fire_group.unwrap_or(if flags & 0x2 != 0 { "secondary" } else { "primary" });
        let dont_fire_at_fast_ships = (flags & 0x8) > 0;
        let loop_sound = (flags & 0x10) > 0;
        let pass_through_shields = (flags & 0x20) > 0;
        let fire_simultaneously = (flags & 0x40) > 0;
        let vulnerable_to_pd = (flags & 0x80) == 0;
        let hits_firing_ship = (flags & 0x100) == 0;
        let blind_front = (flags & 0x1000) > 0;
        let blind_side = (flags & 0x2000) > 0;
        let blind_back = (flags & 0x4000) > 0;
        let flak = (flags & 0x8000) > 0;

        let guided_flags = r.int16(0);
        let pass_over_asteroids = (guided_flags & 0x1) > 0;
        let decoyed_by_asteroids = (guided_flags & 0x2) > 0;
        let confused_by_interference = (guided_flags & 0x8) > 0;
        let turns_away_if_jammed = (guided_flags & 0x10) > 0;
        let cant_fire_while_ionized = (guided_flags & 0x20) > 0;
        let attack_parent_if_jammed = (guided_flags & 0x8000) > 0;

        // Smoke set: read but not output (cicnSmoke is not a WeaponData field).
        let _smoke_set = maybe_null(r.int16(0), 0);
        let mut decay = r.int16(0);
        let mut trail_particles = Particles {
            count: r.int16(0),
            velocity: r.int16(0),
            life_min: r.int16(0),
            life_max: r.int16(0),
            color: color32(r.uint32(0)) % 0xff00_0000,
        };
        let mut beam_length = r.int16(0);
        let bw = r.int16(0);
        let mut beam_width = bw;
        let mut spin_rate = bw;
        let mut corona_falloff = r.int16(0);
        let mut beam_color = color32(r.uint32(0));
        let mut corona_color = color32(r.uint32(0));
        let sub_count = r.int16(0);
        let sub_id = r.int16(0);
        let sub_theta = r.int16(0);
        let sub_limit = r.int16(0);
        let mut prox_safety = r.int16(0);
        let flags2 = r.int16(0);
        let prox_hit_all = (flags2 & 0x8) > 0 || guidance != "guided";
        let mut submunition = None;
        if sub_id >= 128 && sub_count > 0 {
            submunition = Some(Submunition {
                count: sub_count,
                id: sub_id,
                theta: sub_theta,
                limit: sub_limit,
                fire_at_nearest: (flags2 & 0x10) > 0,
                sub_if_expire: (flags2 & 0x20) == 0,
            });
        }
        let npc_cant_use = (flags2 & 0x100) > 0;
        let use_firing_animation = (flags2 & 0x200) > 0;
        let planet_type = (flags2 & 0x400) > 0;
        let disable_only = (flags2 & 0x1000) > 0;
        let fire_while_cloaked = (flags2 & 0x4000) > 0;
        let asteroid_miner = (flags2 & 0x8000) > 0;
        let mut ionization = r.int16(0);
        let hit_part_count = r.int16(0);
        let hit_part_life = r.int16(0);
        let hit_part_vel = r.int16(0);
        let hit_part_color = color32(r.uint32(0)) % 0xff00_0000;
        let mut hit_particles = Particles {
            count: hit_part_count,
            life_min: hit_part_life,
            life_max: hit_part_life,
            velocity: hit_part_vel,
            color: hit_part_color,
        };
        let recoil = r.int16(0);
        let _ = recoil;
        let exit_type_n = r.int16(0);
        let mut exit_type = match exit_type_n {
            0 => "gun",
            1 => "turret",
            2 => "guided",
            3 => "beam",
            _ => "center",
        };
        let burst_count = r.int16(0);
        let burst_reload = r.int16(0);
        let jam_vuln = [r.int16(0), r.int16(0), r.int16(0), r.int16(0)];
        let flags3 = r.int16(0);
        let one_ammo_per_burst = (flags3 & 0x1) > 0;
        let translucent = (flags3 & 0x2) > 0;
        let cant_fire_until_shot_expires = (flags3 & 0x4) > 0;
        let fires_from_closest_to_target = (flags3 & 0x10) > 0;
        let exclusive = (flags3 & 0x20) > 0;
        let durability = r.int16(0);
        let turn_rate = r.int16(0);
        let max_ammo = r.int16(0);
        let mut lightning_density = r.int16(0);
        let mut lightning_amplitude = r.int16(0);
        let mut ionize_color = color32(r.uint32(0));

        let is_beam = guidance == "beam" || guidance == "beamTurret" || guidance == "pointDefenseBeam";
        let is_bay = guidance == "bay";
        let no_particles = Particles { count: 0, velocity: 0, life_min: 0, life_max: 0, color: 0 };
        if is_beam || is_bay {
            prox_radius = 0;
            blast_radius = 0;
            trail_particles = no_particles;
            prox_safety = 0;
        }
        // A beam keeps its SubCount to SubLimit, though the template calls them filler: beams with
        // submunitions are an extension of NovaJS's that stays (`weap_resource.ts`, Matthew 2026-12-30).
        if is_bay {
            submunition = None;
            impact = 0;
            explosion = None;
            explosion128sparks = false;
            decay = 0;
            beam_length = 0;
            beam_width = 0;
            spin_rate = 0;
            corona_falloff = 0;
            beam_color = color32(0);
            corona_color = color32(0);
            ionization = 0;
            hit_particles = no_particles;
            exit_type = "center";
            lightning_density = 0;
            lightning_amplitude = 0;
            ionize_color = color32(0);
        }
        Ok(WeapRes {
            reload,
            duration,
            armor_damage,
            shield_damage,
            guidance_n,
            guidance,
            speed,
            ammo_type,
            graphic,
            accuracy,
            fires_at_fixed_angle,
            sound,
            impact,
            explosion,
            explosion128sparks,
            prox_radius,
            blast_radius,
            flags,
            spin_shots,
            fire_group,
            dont_fire_at_fast_ships,
            loop_sound,
            pass_through_shields,
            fire_simultaneously,
            vulnerable_to_pd,
            hits_firing_ship,
            blind_front,
            blind_side,
            blind_back,
            flak,
            pass_over_asteroids,
            decoyed_by_asteroids,
            confused_by_interference,
            turns_away_if_jammed,
            cant_fire_while_ionized,
            attack_parent_if_jammed,
            decay,
            trail_particles,
            beam_length,
            beam_width,
            spin_rate,
            corona_falloff,
            beam_color,
            corona_color,
            lightning_density,
            lightning_amplitude,
            prox_safety,
            prox_hit_all,
            submunition,
            npc_cant_use,
            use_firing_animation,
            planet_type,
            disable_only,
            fire_while_cloaked,
            asteroid_miner,
            ionization,
            hit_particles,
            exit_type,
            burst_count,
            burst_reload,
            jam_vuln,
            one_ammo_per_burst,
            translucent,
            cant_fire_until_shot_expires,
            fires_from_closest_to_target,
            exclusive,
            durability,
            turn_rate,
            max_ammo,
            ionize_color,
        })
    }
}

#[derive(Debug, Clone)]
pub struct ImageInfo {
    pub id: i32,
    pub set_count: i32,
}

/// shan_resource.ts
#[derive(Debug, Clone)]
pub struct ShanRes {
    /// baseImage, altImage, glowImage, lightImage, weapImage, shieldImage
    /// (the TS `images` object's key order); None = absent.
    pub images: [(&'static str, Option<ImageInfo>); 6],
    pub extra_frame_purpose: &'static str,
    pub stop_animation_when_disabled: bool,
    pub hide_alt_sprites_when_disabled: bool,
    pub hide_lights_when_disabled: bool,
    pub unfold_when_firing: bool,
    pub anim_delay: i32,
    pub weap_decay: i32,
    pub frames_per: i32,
    /// (mode, a, b, c, d)
    pub blink: Option<(&'static str, i32, i32, i32, i32)>,
    /// gun, turret, guided, beam: four [x, y, z] each
    pub exit_points: [[[i32; 3]; 4]; 4],
    pub up_compress: [i32; 2],
    pub down_compress: [i32; 2],
}

impl ShanRes {
    pub fn base_image(&self) -> &ImageInfo {
        self.images[0].1.as_ref().unwrap()
    }
}

/// shan_resource.ts extraFramePurpose
pub fn extra_frame_purpose(flags: i32) -> &'static str {
    if flags & 0x1 != 0 {
        "banking"
    } else if flags & 0x2 != 0 {
        "folding"
    } else if flags & 0x4 != 0 {
        "keyCarried"
    } else if flags & 0x8 != 0 {
        "animation"
    } else {
        "unknown"
    }
}

impl Construct for ShanRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let image = |r: &mut Reader, has_set_count: bool| -> (Option<ImageInfo>, i32) {
            let id = r.int16(-1);
            let _mask = r.int16(-1);
            let set_count = if has_set_count { r.int16(0) } else { 0 };
            let _w = r.int16(0);
            let _h = r.int16(0);
            (if id <= 0 { None } else { Some(ImageInfo { id, set_count }) }, 0)
        };
        let (base, _) = image(&mut r, true);
        let base = base.ok_or_else(|| "Required image was null".to_string())?;
        let _transparency = r.int16(0);
        let (alt, _) = image(&mut r, true);
        let (glow, _) = image(&mut r, false);
        let (light, _) = image(&mut r, false);
        let (weap, _) = image(&mut r, false);
        let flag_n = r.uint16(0);
        let anim_delay = r.int16(0);
        let weap_decay = r.int16(0);
        let frames_per = r.int16(0);
        let blink_mode = r.int16(0);
        let bp = [r.int16(0), r.int16(0), r.int16(0), r.int16(0)];
        let blink = if blink_mode != -1 && blink_mode != 0 {
            let mode = match blink_mode {
                1 => "square",
                2 => "triangle",
                3 => "random",
                _ => "unknown",
            };
            Some((mode, bp[0], bp[1], bp[2], bp[3]))
        } else {
            None
        };
        let (shield, _) = image(&mut r, false);
        let mut xy = [[[0i32; 4]; 2]; 4];
        for t in xy.iter_mut() {
            for k in 0..4 {
                t[0][k] = r.int16(0);
            }
            for k in 0..4 {
                t[1][k] = r.int16(0);
            }
        }
        let or100 = |v: i32| if v == 0 { 100 } else { v };
        let up_compress = [or100(r.int16(0)), or100(r.int16(0))];
        let down_compress = [or100(r.int16(0)), or100(r.int16(0))];
        let mut exit_points = [[[0i32; 3]; 4]; 4];
        for (t, ep) in exit_points.iter_mut().enumerate() {
            let z = [r.int16(0), r.int16(0), r.int16(0), r.int16(0)];
            for i in 0..4 {
                ep[i] = [xy[t][0][i], xy[t][1][i], z[i]];
            }
        }
        Ok(ShanRes {
            images: [
                ("baseImage", Some(base)),
                ("altImage", alt),
                ("glowImage", glow),
                ("lightImage", light),
                ("weapImage", weap),
                ("shieldImage", shield),
            ],
            extra_frame_purpose: extra_frame_purpose(flag_n),
            stop_animation_when_disabled: (flag_n & 0x10) > 0,
            hide_alt_sprites_when_disabled: (flag_n & 0x20) > 0,
            hide_lights_when_disabled: (flag_n & 0x40) > 0,
            unfold_when_firing: (flag_n & 0x80) > 0,
            anim_delay,
            weap_decay,
            frames_per,
            blink,
            exit_points,
            up_compress,
            down_compress,
        })
    }
}

/// rled_resource.ts: the header only (frame size; frame count read lazily
/// in TS, so a short header makes only that read fail).
#[derive(Debug, Clone)]
pub struct RledRes {
    pub size: [i32; 2],
    /// `numberOfFrames` (getUint16(8)), None where that read throws.
    pub number_of_frames: Option<i32>,
    /// The resource's data, for the pixel decode the sprite sheet hulls
    /// need (`crate::rled::decode_masks`).
    pub data: std::sync::Arc<[u8]>,
}

impl Construct for RledRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let d = data.ok_or_else(|| "TypeError: Cannot read properties of undefined (reading 'getUint16')".to_string())?;
        if d.len() < 4 {
            return Err("RangeError: Offset is outside the bounds of the DataView".into());
        }
        let u16at = |i: usize| u16::from_be_bytes([d[i], d[i + 1]]) as i32;
        Ok(RledRes {
            size: [u16at(0), u16at(2)],
            number_of_frames: if d.len() >= 10 { Some(u16at(8)) } else { None },
            data: d.into(),
        })
    }
}

/// spin_resource.ts
#[derive(Debug, Clone)]
pub struct SpinRes {
    pub sprite_id: i32,
    pub sprite_size: [i32; 2],
}

impl Construct for SpinRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let sprite_id = r.int16(0);
        r.int16(0); // maskID
        let sprite_size = [r.int16(0), r.int16(0)];
        Ok(SpinRes { sprite_id, sprite_size })
    }
}

/// boom_resource.ts: only existence matters here (and the constructor's throw).
#[derive(Debug, Clone)]
pub struct BoomRes;

impl Construct for BoomRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        r.int16(0);
        r.int16(-1);
        if r.int16(-1) == -1 {
            return Err("Boom had no graphic".into());
        }
        Ok(BoomRes)
    }
}

/// pict_resource.ts / snd_resource.ts: constructors that read nothing.
#[derive(Debug, Clone)]
pub struct Opaque;

impl Construct for Opaque {
    fn construct(_id: i16, _data: Option<&[u8]>) -> CtorResult<Self> {
        Ok(Opaque)
    }
}

/// intf_resource.ts: only existence matters (a Reader over the data, which
/// throws only on undefined data).
#[derive(Debug, Clone)]
pub struct IntfRes;

impl Construct for IntfRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        need(data)?;
        Ok(IntfRes)
    }
}

/// desc_resource.ts
#[derive(Debug, Clone)]
pub struct DescRes {
    pub text: String,
    pub graphic: i32,
    pub movie_file: String,
}

impl Construct for DescRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let d = need(data)?;
        let i = d.iter().position(|&b| b == 0).unwrap_or(d.len());
        let text = decode_macroman(&d[..i]);
        let after = (i + 1).min(d.len());
        let mut r = Reader::new(&d[after..]);
        let graphic = r.int16(-1);
        let movie_file = r.string(0x20);
        r.uint16(0);
        Ok(DescRes { text, graphic, movie_file })
    }
}

/// strn_resource.ts (STR#)
#[derive(Debug, Clone)]
pub struct StrNRes {
    pub strings: Vec<String>,
}

impl Construct for StrNRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let count = r.uint16(0);
        Ok(StrNRes { strings: (0..count).map(|_| r.pstring()).collect() })
    }
}

/// govt_resource.ts
#[derive(Debug, Clone)]
pub struct GovtRes {
    pub voice_type: i32,
    pub flags: i32,
    pub flags2: i32,
    pub cant_be_hailed: bool,
    pub no_distress_messages: bool,
    pub scan_fine: i32,
    pub crime_tol: i32,
    pub smug_penalty: i32,
    pub disab_penalty: i32,
    pub board_penalty: i32,
    pub kill_penalty: i32,
    pub shoot_penalty: i32,
    pub initial_rec: i32,
    pub max_odds: i32,
    pub classes: Vec<i32>,
    pub allies: Vec<i32>,
    pub enemies: Vec<i32>,
    pub skill_mult: i32,
    pub scan_mask: i32,
    pub comm_name: String,
    pub target_code: String,
    pub require: u64,
    pub inh_jam: [i32; 4],
    pub medium_name: String,
    pub color: i64,
    pub ship_color: i64,
    pub interface: i32,
    pub news_pic: i32,
}

impl Construct for GovtRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let voice_type = r.int16(0);
        let flags = r.uint16(0);
        let flags2 = r.uint16(0);
        let scan_fine = r.int16(0);
        let crime_tol = r.int16(0);
        let smug_penalty = r.int16(0);
        let disab_penalty = r.int16(0);
        let board_penalty = r.int16(0);
        let kill_penalty = r.int16(0);
        let shoot_penalty = r.int16(0);
        let initial_rec = r.int16(0);
        let max_odds = r.int16(0);
        let used = |r: &mut Reader| -> Vec<i32> { (0..4).map(|_| r.int16(-1)).filter(|&c| c != -1).collect() };
        let classes = used(&mut r);
        let allies = used(&mut r);
        let enemies = used(&mut r);
        let skill_mult = r.int16(0);
        let scan_mask = r.uint16(0);
        let comm_name = r.string(16);
        let target_code = r.string(16);
        let require = r.uint64(0);
        let inh_jam = [r.int16(0), r.int16(0), r.int16(0), r.int16(0)];
        let medium_name = r.string(64);
        let color = r.uint32(0);
        let ship_color = r.uint32(0);
        let interface = r.int16(0);
        let news_pic = r.int16(0);
        Ok(GovtRes {
            voice_type,
            flags,
            flags2,
            cant_be_hailed: flags & 0x0400 != 0,
            no_distress_messages: flags2 & 0x0008 != 0,
            scan_fine,
            crime_tol,
            smug_penalty,
            disab_penalty,
            board_penalty,
            kill_penalty,
            shoot_penalty,
            initial_rec,
            max_odds,
            classes,
            allies,
            enemies,
            skill_mult,
            scan_mask,
            comm_name,
            target_code,
            require,
            inh_jam,
            medium_name,
            color,
            ship_color,
            interface,
            news_pic,
        })
    }
}

/// cron_resource.ts
#[derive(Debug, Clone)]
pub struct CronRes {
    pub first_day: i32,
    pub first_month: i32,
    pub first_year: i32,
    pub last_day: i32,
    pub last_month: i32,
    pub last_year: i32,
    pub random: i32,
    pub duration: i32,
    pub pre_holdoff: i32,
    pub post_holdoff: i32,
    pub ind_news_str: i32,
    pub flags: i32,
    pub enable_on: String,
    pub on_start: String,
    pub on_end: String,
    pub contribute: u64,
    pub require: u64,
    /// (govt, newsStr)
    pub govt_news: Vec<(i32, i32)>,
}

impl Construct for CronRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let first_day = r.int16(0);
        let first_month = r.int16(0);
        let first_year = r.int16(0);
        let last_day = r.int16(0);
        let last_month = r.int16(0);
        let last_year = r.int16(0);
        let random = r.int16(0);
        let duration = r.int16(0);
        let pre_holdoff = r.int16(0);
        let post_holdoff = r.int16(0);
        let ind_news_str = r.int16(-1);
        let flags = r.uint16(0);
        let enable_on = r.string(0xff);
        let on_start = r.string(0xff);
        let on_end = r.string(0x100);
        let contribute = r.uint64(0);
        let require = r.uint64(0);
        let govts: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let news: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let govt_news = (0..4).filter(|&i| govts[i] >= 128).map(|i| (govts[i], news[i])).collect();
        Ok(CronRes {
            first_day,
            first_month,
            first_year,
            last_day,
            last_month,
            last_year,
            random,
            duration,
            pre_holdoff,
            post_holdoff,
            ind_news_str,
            flags,
            enable_on,
            on_start,
            on_end,
            contribute,
            require,
            govt_news,
        })
    }
}

/// misn_resource.ts
#[derive(Debug, Clone)]
pub struct MisnRes {
    pub avail_stel: i32,
    pub avail_loc: i32,
    pub avail_record: i32,
    pub avail_rating: i32,
    pub avail_random: i32,
    pub travel_stel: i32,
    pub return_stel: i32,
    pub cargo_type: i32,
    pub cargo_qty: i32,
    pub pickup_mode: i32,
    pub dropoff_mode: i32,
    pub scan_mask: i32,
    pub pay_val: i64,
    pub ship_count: i32,
    pub ship_syst: i32,
    pub ship_dude: i32,
    pub ship_goal: i32,
    pub ship_behav: i32,
    pub ship_name_id: i32,
    pub ship_start: i32,
    pub comp_govt: i32,
    pub comp_reward: i32,
    pub ship_subtitle: i32,
    pub brief_text: i32,
    pub quick_brief: i32,
    pub load_carg_text: i32,
    pub drop_carg_text: i32,
    pub comp_text: i32,
    pub fail_text: i32,
    pub time_limit: i32,
    pub can_abort: i32,
    pub ship_done_text: i32,
    pub aux_ship_count: i32,
    pub aux_ship_dude: i32,
    pub aux_ship_syst: i32,
    pub flags: i32,
    pub flags2: i32,
    pub refuse_text: i32,
    pub avail_ship_type: i32,
    pub avail_bits: String,
    pub on_accept: String,
    pub on_refuse: String,
    pub on_success: String,
    pub on_failure: String,
    pub on_abort: String,
    pub require: u64,
    pub date_post_inc: i32,
    pub on_ship_done: String,
    pub accept_button: String,
    pub refuse_button: String,
    pub disp_weight: i32,
}

impl Construct for MisnRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let avail_stel = r.int16(-1);
        r.skip(2);
        let avail_loc = r.int16(0);
        let avail_record = r.int16(0);
        let avail_rating = r.int16(0);
        let avail_random = r.int16(0);
        let travel_stel = r.int16(-1);
        let return_stel = r.int16(-1);
        let cargo_type = r.int16(-1);
        let cargo_qty = r.int16(0);
        let pickup_mode = r.int16(-1);
        let dropoff_mode = r.int16(-1);
        let scan_mask = r.uint16(0);
        r.skip(2);
        let pay_val = r.int32(0);
        let ship_count = r.int16(0);
        let ship_syst = r.int16(-1);
        let ship_dude = r.int16(-1);
        let ship_goal = r.int16(-1);
        let ship_behav = r.int16(-1);
        let ship_name_id = r.int16(-1);
        let ship_start = r.int16(0);
        let comp_govt = r.int16(-1);
        let comp_reward = r.int16(0);
        let ship_subtitle = r.int16(-1);
        let brief_text = r.int16(-1);
        let quick_brief = r.int16(-1);
        let load_carg_text = r.int16(-1);
        let drop_carg_text = r.int16(-1);
        let comp_text = r.int16(-1);
        let fail_text = r.int16(-1);
        let time_limit = r.int16(0);
        let can_abort = r.uint16(0);
        let ship_done_text = r.int16(-1);
        r.skip(2);
        let aux_ship_count = r.int16(0);
        let aux_ship_dude = r.int16(-1);
        let aux_ship_syst = r.int16(-1);
        r.skip(2);
        let flags = r.uint16(0);
        let flags2 = r.uint16(0);
        r.skip(2);
        r.skip(2);
        let refuse_text = r.int16(-1);
        let avail_ship_type = r.int16(-1);
        let avail_bits = r.string(0xff);
        let on_accept = r.string(0xff);
        let on_refuse = r.string(0xff);
        let on_success = r.string(0xff);
        let on_failure = r.string(0xff);
        let on_abort = r.string(0xff);
        let require = r.uint64(0);
        let date_post_inc = r.int16(0);
        let on_ship_done = r.string(0xff);
        let accept_button = r.string(0x20);
        let refuse_button = r.string(0x21);
        let disp_weight = r.int16(0);
        r.skip(0x10);
        Ok(MisnRes {
            avail_stel,
            avail_loc,
            avail_record,
            avail_rating,
            avail_random,
            travel_stel,
            return_stel,
            cargo_type,
            cargo_qty,
            pickup_mode,
            dropoff_mode,
            scan_mask,
            pay_val,
            ship_count,
            ship_syst,
            ship_dude,
            ship_goal,
            ship_behav,
            ship_name_id,
            ship_start,
            comp_govt,
            comp_reward,
            ship_subtitle,
            brief_text,
            quick_brief,
            load_carg_text,
            drop_carg_text,
            comp_text,
            fail_text,
            time_limit,
            can_abort,
            ship_done_text,
            aux_ship_count,
            aux_ship_dude,
            aux_ship_syst,
            flags,
            flags2,
            refuse_text,
            avail_ship_type,
            avail_bits,
            on_accept,
            on_refuse,
            on_success,
            on_failure,
            on_abort,
            require,
            date_post_inc,
            on_ship_done,
            accept_button,
            refuse_button,
            disp_weight,
        })
    }
}

/// rank_resource.ts
#[derive(Debug, Clone)]
pub struct RankRes {
    pub weight: i32,
    pub affil_govt: i32,
    pub price_mod: i32,
    pub salary: i64,
    pub salary_cap: i64,
    pub contribute: u64,
    pub flags: i32,
    pub conv_name: String,
    pub conv_short_name: String,
}

impl Construct for RankRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let weight = r.int16(0);
        let affil_govt = r.int16(-1);
        let price_mod = r.int16(0);
        let salary = r.int32(0);
        let salary_cap = r.int32(0);
        let contribute = r.uint64(0);
        let flags = r.uint16(0);
        let conv_name = r.string(64);
        let conv_short_name = r.string(64);
        Ok(RankRes { weight, affil_govt, price_mod, salary, salary_cap, contribute, flags, conv_name, conv_short_name })
    }
}

/// roid_resource.ts
#[derive(Debug, Clone)]
pub struct RoidRes {
    pub strength: i32,
    pub spin_rate: i32,
    pub yield_type: i32,
    pub yield_quantity: i32,
    pub particle_count: i32,
    pub particle_color: i64,
    pub frag_types: Vec<i32>,
    pub frag_count: i32,
    pub explode_type: i32,
    pub mass: i32,
}

impl Construct for RoidRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let strength = r.int16(0);
        let spin_rate = r.int16(0);
        let yield_type = r.int16(-1);
        let yield_quantity = r.int16(0);
        let particle_count = r.int16(0);
        let particle_color = r.uint32(0);
        let frag_types = (0..2).map(|_| r.int16(-1)).collect::<Vec<_>>().into_iter().filter(|&id| id != -1).collect();
        let frag_count = r.int16(0);
        let explode_type = r.int16(-1);
        let mass = r.int16(0);
        Ok(RoidRes {
            strength,
            spin_rate,
            yield_type,
            yield_quantity,
            particle_count,
            particle_color,
            frag_types,
            frag_count,
            explode_type,
            mass,
        })
    }
}

/// dude_resource.ts
#[derive(Debug, Clone)]
pub struct DudeRes {
    pub ai_type: i32,
    pub govt: i32,
    pub flags: i32,
    pub immune_to_player: bool,
    pub info_types: i32,
    /// (shïp id, probability)
    pub ships: Vec<(i32, i32)>,
}

impl Construct for DudeRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let ai_type = r.int16(0);
        let govt = r.int16(-1);
        let flags = r.uint16(0);
        let info_types = r.uint16(0);
        let ids: Vec<i32> = (0..16).map(|_| r.int16(-1)).collect();
        let probs: Vec<i32> = (0..16).map(|_| r.int16(0)).collect();
        let ships = (0..16).filter(|&i| ids[i] >= 128).map(|i| (ids[i], probs[i])).collect();
        Ok(DudeRes { ai_type, govt, flags, immune_to_player: flags & 0x0100 != 0, info_types, ships })
    }
}

/// flet_resource.ts
#[derive(Debug, Clone)]
pub struct FletRes {
    pub lead_ship: i32,
    /// (shïp id, min, max)
    pub escorts: Vec<(i32, i32, i32)>,
    pub govt: i32,
    pub link_syst: i32,
    pub appear_on: String,
}

impl Construct for FletRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let lead_ship = r.int16(-1);
        let ids: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let mins: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let maxes: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let escorts = (0..4).filter(|&i| ids[i] >= 128).map(|i| (ids[i], mins[i], maxes[i])).collect();
        let govt = r.int16(-1);
        let link_syst = r.int16(-1);
        let appear_on = r.string(0x100);
        r.int16(-1);
        r.uint16(0);
        Ok(FletRes { lead_ship, escorts, govt, link_syst, appear_on })
    }
}

/// junk_resource.ts
#[derive(Debug, Clone)]
pub struct JunkRes {
    pub sold_at: Vec<i32>,
    pub bought_at: Vec<i32>,
    pub base_price: i32,
    pub flags: i32,
    pub scan_mask: i32,
    pub lc_name: String,
    pub abbrev: String,
    pub buy_on: String,
    pub sell_on: String,
}

impl Construct for JunkRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let used = |r: &mut Reader| -> Vec<i32> { (0..8).map(|_| r.int16(-1)).collect::<Vec<_>>().into_iter().filter(|&id| id >= 128).collect() };
        let sold_at = used(&mut r);
        let bought_at = used(&mut r);
        let base_price = r.int16(0);
        let flags = r.uint16(0);
        let scan_mask = r.uint16(0);
        let lc_name = r.string(0x40);
        let abbrev = r.string(0x40);
        let buy_on = r.string(0xff);
        let sell_on = r.string(0xff);
        Ok(JunkRes { sold_at, bought_at, base_price, flags, scan_mask, lc_name, abbrev, buy_on, sell_on })
    }
}

/// oops_resource.ts
#[derive(Debug, Clone)]
pub struct OopsRes {
    pub stellar: i32,
    pub commodity: i32,
    pub price_delta: i32,
    pub duration: i32,
    pub freq: i32,
    pub activate_on: String,
}

impl Construct for OopsRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let stellar = r.int16(-1);
        let commodity = r.int16(0);
        let price_delta = r.int16(0);
        let duration = r.int16(0);
        let freq = r.int16(0);
        let activate_on = r.string(0x100);
        r.skip(0x10);
        Ok(OopsRes { stellar, commodity, price_delta, duration, freq, activate_on })
    }
}

/// pers_resource.ts
#[derive(Debug, Clone)]
pub struct PersRes {
    pub link_system: i32,
    pub govt: i32,
    pub ai_type: i32,
    pub aggression: i32,
    pub cowardice: i32,
    pub ship_type: i32,
    /// (wëap id, count, ammo)
    pub weapons: Vec<(i32, i32, i32)>,
    pub credits: i64,
    pub shield_mod: i32,
    pub hail_pict: i32,
    pub comm_quote: i32,
    pub hail_quote: i32,
    pub link_mission: i32,
    pub flags: i32,
    pub active_on: String,
    pub grant_class: i32,
    pub grant_count: i32,
    pub grant_chance: i32,
    pub subtitle: String,
    pub color: i64,
    pub flags2: i32,
}

impl Construct for PersRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let link_system = r.int16(-1);
        let govt = r.int16(-1);
        let ai_type = r.int16(0);
        let aggression = r.int16(0);
        let cowardice = r.int16(0);
        let ship_type = r.int16(-1);
        let ids: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let counts: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let ammo: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let weapons = (0..4).filter(|&i| ids[i] >= 128).map(|i| (ids[i], counts[i], ammo[i])).collect();
        let credits = r.int32(0);
        let shield_mod = r.int16(0);
        let hail_pict = r.int16(-1);
        let comm_quote = r.int16(-1);
        let hail_quote = r.int16(-1);
        let link_mission = r.int16(-1);
        let flags = r.uint16(0);
        let active_on = r.string(256);
        let grant_class = r.int16(0);
        let grant_count = r.int16(0);
        let grant_chance = r.int16(0);
        let subtitle = r.string(64);
        let color = r.uint32(0);
        let flags2 = r.uint16(0);
        Ok(PersRes {
            link_system,
            govt,
            ai_type,
            aggression,
            cowardice,
            ship_type,
            weapons,
            credits,
            shield_mod,
            hail_pict,
            comm_quote,
            hail_quote,
            link_mission,
            flags,
            active_on,
            grant_class,
            grant_count,
            grant_chance,
            subtitle,
            color,
            flags2,
        })
    }
}

/// spob_resource.ts
#[derive(Debug, Clone)]
pub struct SpobRes {
    pub position: [i32; 2],
    pub graphic: i32,
    pub ty: i32,
    pub flags: i64,
    pub tribute: i32,
    pub tech_level: i32,
    pub special_tech: Vec<i32>,
    pub government: i32,
    pub min_status: i32,
    pub landing_pict_id: i32,
    pub landing_desc_id: i32,
    pub ambient_sound: i32,
    pub defense_dude: i32,
    pub defense_count: i32,
    pub flags2: i32,
    pub is_hypergate: bool,
    pub is_wormhole: bool,
    pub animation_delay: i32,
    pub frame0_bias: i32,
    pub hyperlinks: Vec<i32>,
    pub on_dominate: String,
    pub on_release: String,
    pub landing_fee: i64,
    pub gravity: i32,
    pub weapon: i32,
    pub strength: i64,
    pub dead_type: i32,
    pub dead_time: i32,
    pub explosion: Option<i32>,
    pub explosion_sparks: bool,
    pub on_destroy: String,
    pub on_regen: String,
}

impl Construct for SpobRes {
    fn construct(id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let position = [r.int16(0), r.int16(0)];
        let ty = r.int16(0);
        let mut graphic = ty + 2000;
        if graphic > 2058 {
            graphic -= 1;
        }
        let flags = r.uint32(0);
        let tribute = r.int16(0);
        let tech_level = r.int16(0);
        let mut special_tech = vec![r.int16(0), r.int16(0), r.int16(0)];
        let government = r.int16(-1);
        let min_status = r.int16(0);
        let landing_pict_id = r.uint16(0);
        let ambient_sound = r.int16(-1);
        let defense_dude = r.int16(-1);
        let defense_count = r.int16(0);
        let flags2 = r.uint16(0);
        let animation_delay = r.int16(0);
        let frame0_bias = r.int16(0);
        let hyperlinks = (0..8).map(|_| r.int16(-1)).collect::<Vec<_>>().into_iter().filter(|&i| i >= 128).collect();
        let on_dominate = r.string(0xff);
        let on_release = r.string(0xff);
        let landing_fee = r.int32(0);
        let gravity = r.int16(0);
        let weapon = r.int16(-1);
        let strength = r.int32(0);
        let dead_type = r.int16(-1);
        let dead_time = r.int16(0);
        let mut explosion = r.int16(-1);
        let explosion_sparks = explosion >= 1000;
        if explosion_sparks {
            explosion -= 1000;
        }
        let explosion = if explosion == -1 { None } else { Some(explosion + 128) };
        let on_destroy = r.string(0xff);
        let on_regen = r.string(0xff);
        special_tech.extend((0..5).map(|_| r.int16(0)).collect::<Vec<_>>());
        Ok(SpobRes {
            position,
            graphic,
            ty,
            flags,
            tribute,
            tech_level,
            special_tech,
            government,
            min_status,
            landing_pict_id,
            landing_desc_id: id as i32,
            ambient_sound,
            defense_dude,
            defense_count,
            flags2,
            is_hypergate: flags2 & 0x1000 != 0,
            is_wormhole: flags2 & 0x2000 != 0,
            animation_delay,
            frame0_bias,
            hyperlinks,
            on_dominate,
            on_release,
            landing_fee,
            gravity,
            weapon,
            strength,
            dead_type,
            dead_time,
            explosion,
            explosion_sparks,
            on_destroy,
            on_regen,
        })
    }
}

/// syst_resource.ts
#[derive(Debug, Clone)]
pub struct SystRes {
    pub position: [i32; 2],
    /// A JS Set: first-insertion order, no duplicates.
    pub links: Vec<i32>,
    pub spobs: Vec<i32>,
    pub dudes: Vec<(i32, i32)>,
    pub fleets: Vec<(i32, i32)>,
    pub avg_ships: i32,
    pub govt: i32,
    pub message_buoy: i32,
    pub asteroids: i32,
    pub interference: i32,
    pub persons: Vec<(i32, i32)>,
    pub background_color: i64,
    pub murk: i32,
    pub asteroid_types: i32,
    pub visibility: String,
    pub reinforcement_fleet: i32,
    pub reinforcement_time: i32,
    pub reinforcement_interval: i32,
}

impl Construct for SystRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let position = [r.int16(0), r.int16(0)];
        let mut links = Vec::new();
        for id in (0..16).map(|_| r.int16(-1)).collect::<Vec<_>>() {
            if id >= 128 && !links.contains(&id) {
                links.push(id);
            }
        }
        let spobs = (0..16).map(|_| r.int16(-1)).collect::<Vec<_>>().into_iter().filter(|&i| i >= 128).collect();
        let dude_ids: Vec<i32> = (0..8).map(|_| r.int16(-1)).collect();
        let dude_chances: Vec<i32> = (0..8).map(|_| r.int16(0)).collect();
        let dudes = (0..8).filter(|&i| dude_ids[i] >= 128).map(|i| (dude_ids[i], dude_chances[i])).collect();
        let fleets = (0..8).filter(|&i| dude_ids[i] <= -128).map(|i| (-dude_ids[i], dude_chances[i])).collect();
        let avg_ships = r.int16(0);
        let govt = r.int16(-1);
        let message_buoy = r.int16(-1);
        let asteroids = r.int16(0);
        let interference = r.int16(0);
        let pers_ids: Vec<i32> = (0..8).map(|_| r.int16(-1)).collect();
        let pers_chances: Vec<i32> = (0..8).map(|_| r.int16(0)).collect();
        let persons = (0..8).filter(|&i| pers_ids[i] >= 128).map(|i| (pers_ids[i], pers_chances[i])).collect();
        let background_color = r.uint32(0);
        let murk = r.int16(0);
        let asteroid_types = r.uint16(0);
        let visibility = r.string(0x100);
        let reinforcement_fleet = r.int16(-1);
        let reinforcement_time = r.int16(0);
        let reinforcement_interval = r.int16(0);
        Ok(SystRes {
            position,
            links,
            spobs,
            dudes,
            fleets,
            avg_ships,
            govt,
            message_buoy,
            asteroids,
            interference,
            persons,
            background_color,
            murk,
            asteroid_types,
            visibility,
            reinforcement_fleet,
            reinforcement_time,
            reinforcement_interval,
        })
    }
}

/// char_resource.ts
#[derive(Debug, Clone)]
pub struct CharRes {
    pub starting_credits: i64,
    pub starting_ship: i32,
    pub starting_systems: Vec<i32>,
    /// (govt, status)
    pub govt_statuses: Vec<(i32, i32)>,
    pub combat_rating: i32,
    /// (pict, delay)
    pub intro_picts: Vec<(i32, i32)>,
    pub intro_text: i32,
    pub on_start: String,
    pub flags: i32,
    pub is_default: bool,
    pub starting_day: i32,
    pub starting_month: i32,
    pub starting_year: i32,
    pub date_prefix: String,
    pub date_suffix: String,
}

impl Construct for CharRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        let starting_credits = r.int32(0);
        let starting_ship = r.int16(-1);
        let starting_systems = (0..4).map(|_| r.int16(-1)).collect::<Vec<_>>().into_iter().filter(|&s| s != -1).collect();
        let govts: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let statuses: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let govt_statuses = (0..4).filter(|&i| govts[i] != -1).map(|i| (govts[i], statuses[i])).collect();
        let combat_rating = r.int16(0);
        let picts: Vec<i32> = (0..4).map(|_| r.int16(-1)).collect();
        let delays: Vec<i32> = (0..4).map(|_| r.int16(0)).collect();
        let intro_picts = (0..4).filter(|&i| picts[i] != -1).map(|i| (picts[i], delays[i])).collect();
        let intro_text = r.int16(-1);
        let on_start = r.string(0x100);
        let flags = r.uint16(0);
        let starting_day = r.int16(0);
        let starting_month = r.int16(0);
        let starting_year = r.int16(0);
        let date_prefix = r.string(0x10);
        let date_suffix = r.string(0x10);
        r.skip(0x10);
        Ok(CharRes {
            starting_credits,
            starting_ship,
            starting_systems,
            govt_statuses,
            combat_rating,
            intro_picts,
            intro_text,
            on_start,
            flags,
            is_default: flags & 0x0001 != 0,
            starting_day,
            starting_month,
            starting_year,
            date_prefix,
            date_suffix,
        })
    }
}

/// nebu_resource.ts: only the NCB fields (activeOn, onExplore); Nebula is
/// not a simulation type.
#[derive(Debug, Clone)]
pub struct NebuRes {
    pub active_on: String,
    pub on_explore: String,
}

impl Construct for NebuRes {
    fn construct(_id: i16, data: Option<&[u8]>) -> CtorResult<Self> {
        let mut r = Reader::new(need(data)?);
        r.skip(8);
        let active_on = r.string(0xff);
        let on_explore = r.string(0xff);
        Ok(NebuRes { active_on, on_explore })
    }
}
