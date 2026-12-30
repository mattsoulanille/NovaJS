//! Port of parsers/weapon_parse.ts (and the novadatainterface defaults it uses).

use crate::json::{Json, Obj};
use crate::resources::{Particles, WeapRes};
use crate::space::{Res, Space};
use crate::{base_parse, not_found, FPS};

pub const WEAP_SPEED_FACTOR: f64 = 3.0 / 10.0;
pub const BEAM_COUNT_RATE: f64 = 56.0;
pub const DEFAULT_IONIZE_COLOR: i64 = 0x34C2FF;

pub fn ship_turn_rate_conversion_factor() -> f64 {
    (30.0 / 10.0) * (2.0 * std::f64::consts::PI / 360.0)
}

pub fn is_projectile(g: &str) -> bool {
    matches!(g, "unguided" | "turret" | "guided" | "rocket" | "freefallBomb" | "frontQuadrant" | "rearQuadrant" | "pointDefense")
}
pub fn is_beam(g: &str) -> bool {
    matches!(g, "beam" | "beamTurret" | "pointDefenseBeam")
}
pub fn is_bay(g: &str) -> bool {
    g == "bay"
}

/// novadatainterface getDefaultExitPoints
pub fn default_exit_points() -> Obj {
    Obj::new()
        .with("gun", Json::Arr(vec![]))
        .with("turret", Json::Arr(vec![]))
        .with("guided", Json::Arr(vec![]))
        .with("beam", Json::Arr(vec![]))
        .with("upCompress", Json::Arr(vec![0.into(), 0.into()]))
        .with("downCompress", Json::Arr(vec![0.into(), 0.into()]))
}

pub fn frames_index(start: i64, length: i64) -> Obj {
    Obj::new().with("start", start).with("length", length)
}

/// getDefaultAnimationImage
pub fn default_animation_image() -> Obj {
    Obj::new()
        .with("id", "default")
        .with("dataType", "SpriteSheetImage")
        .with("blendMode", 0)
        .with("frames", Obj::new().with("normal", frames_index(0, 1)))
}

/// getDefaultBaseData
pub fn default_base() -> Obj {
    Obj::new().with("name", "default").with("id", "default").with("prefix", "default").with("writerPrefix", "default")
}

/// getDefaultAnimation
pub fn default_animation() -> Obj {
    let mut o = Obj::new()
        .with("images", Obj::new().with("baseImage", default_animation_image()))
        .with("exitPoints", default_exit_points())
        .with("blink", Json::Null)
        .with("animationMode", Json::Null)
        .with("weapDecay", 0);
    o.spread(&default_base());
    o
}

fn particles(p: &Particles, hit: bool) -> Obj {
    if hit {
        Obj::new()
            .with("count", p.count)
            .with("lifeMin", p.life_min)
            .with("lifeMax", p.life_max)
            .with("velocity", p.velocity)
            .with("color", p.color)
    } else {
        Obj::new()
            .with("count", p.count)
            .with("velocity", p.velocity)
            .with("lifeMin", p.life_min)
            .with("lifeMax", p.life_max)
            .with("color", p.color)
    }
}

fn ammo_type_parse(w: &Res<WeapRes>, space: &Space, base_id: &str) -> Json {
    let weap = &w.r;
    if is_bay(weap.guidance) {
        return Json::Arr(vec!["weapon".into(), base_id.into()]);
    }
    if weap.ammo_type >= 0 && weap.ammo_type <= 255 {
        return match space.weap.local(&w.meta.writer_prefix, weap.ammo_type as i64 + 128) {
            Some(a) => Json::Arr(vec!["weapon".into(), (&a.meta.global_id).into()]),
            None => {
                not_found(&format!("Missing wëap {} for the ammo supply of wëap {}", weap.ammo_type + 128, base_id));
                "unlimited".into()
            }
        };
    }
    if weap.ammo_type <= -1000 {
        return Json::Arr(vec!["energy".into(), (((weap.ammo_type + 1000) as f64).abs() / 10.0).into()]);
    }
    "unlimited".into()
}

fn base_weapon_parse(w: &Res<WeapRes>, space: &Space, base: &Obj) -> Obj {
    let weap = &w.r;
    let base_id = w.meta.global_id.as_str();
    let mut sound: Option<String> = None;
    if let Some(s) = weap.sound {
        sound = space.snd.local(&w.meta.writer_prefix, s as i64).map(|r| r.meta.global_id.clone());
        if sound.is_none() {
            not_found(&format!("Missing snd {} for wëap {}", s, base_id));
        }
    }
    let mut o = base.clone();
    o.set("accuracy", weap.accuracy)
        .set("ammoType", ammo_type_parse(w, space, base_id))
        .set("maxAmmo", weap.max_ammo.max(0))
        .set("burstCount", weap.burst_count.max(0))
        .set("burstReload", weap.burst_reload as f64 / FPS * 1000.0)
        .set("destroyShipWhenFiring", weap.ammo_type == -999)
        .set("exitType", weap.exit_type)
        .set("fireGroup", weap.fire_group)
        .set("reload", weap.reload as f64 / FPS * 1000.0)
        .set("fireSimultaneously", weap.fire_simultaneously)
        .set("shotSpeed", weap.speed as f64 * WEAP_SPEED_FACTOR);
    // `sound: undefined` is dropped by JSON.
    if let Some(s) = sound {
        o.set("sound", s);
    }
    o.set("loopSound", weap.loop_sound)
        .set("useFiringAnimation", weap.use_firing_animation)
        .set("firesFromClosestToTarget", weap.fires_from_closest_to_target)
        .set(
            "turretBlindSpots",
            Obj::new().with("front", weap.blind_front).with("sides", weap.blind_side).with("rear", weap.blind_back),
        )
        .set("firesAtFixedAngle", weap.fires_at_fixed_angle)
        .set("fireWhileCloaked", weap.fire_while_cloaked)
        .set("cantFireWhileIonized", weap.cant_fire_while_ionized)
        .set("cantFireUntilShotExpires", weap.cant_fire_until_shot_expires)
        .set("exclusive", weap.exclusive)
        .set("npcCantUse", weap.npc_cant_use)
        .set("dontFireAtFastShips", weap.dont_fire_at_fast_ships)
        .set("planetType", weap.planet_type);
    o
}

fn resolve_ionize_color(raw: i64) -> i64 {
    if raw & 0xFFFFFF == 0 {
        DEFAULT_IONIZE_COLOR
    } else {
        raw
    }
}

fn not_bay_weapon_parse(w: &Res<WeapRes>, space: &Space, base_weapon: &Obj) -> Obj {
    let weap = &w.r;
    let ns = w.meta.writer_prefix.as_str();
    let id = w.meta.global_id.as_str();
    let mut primary: Json = Json::Null;
    if let Some(e) = weap.explosion {
        match space.boom.local(ns, e as i64) {
            Some(b) => primary = (&b.meta.global_id).into(),
            None => not_found(&format!("Missing primary explosion {} for wëap id {}", e, id)),
        }
    }
    let mut secondary: Json = Json::Null;
    if weap.explosion128sparks {
        match space.boom.local(ns, 128) {
            Some(b) => secondary = (&b.meta.global_id).into(),
            None => not_found(&format!("Missing secondary explosion 128 for wëap id {}", id)),
        }
    }
    let damage_type = if weap.fire_group == "pointDefense" { "pointDefense" } else { "normal" };
    let damage = Obj::new()
        .with("shield", weap.shield_damage)
        .with("armor", weap.armor_damage)
        .with("ionization", weap.ionization)
        .with("ionizationColor", resolve_ionize_color(weap.ionize_color))
        .with("passThroughShield", if weap.pass_through_shields { 1 } else { 0 })
        .with("knockback", weap.impact)
        .with("disableOnly", weap.disable_only);
    let mut submunitions = Vec::new();
    if let Some(s) = &weap.submunition {
        match space.weap.local(ns, s.id as i64) {
            Some(sub) => submunitions.push(Json::Obj(
                Obj::new()
                    .with("count", s.count)
                    .with("fireAtNearest", s.fire_at_nearest)
                    .with("id", &sub.meta.global_id)
                    .with("limit", s.limit)
                    .with("subIfExpire", s.sub_if_expire)
                    .with("theta", s.theta as f64 * 2.0 * std::f64::consts::PI / 360.0),
            )),
            None => not_found(&format!("Missing submunition id {} for wëap {}", s.id, id)),
        }
    }
    let mut o = base_weapon.clone();
    o.set("submunitions", Json::Arr(submunitions))
        .set("damage", damage)
        .set("oneAmmoPerBurst", weap.one_ammo_per_burst)
        .set("shotDuration", weap.duration as f64 * 1000.0 / FPS)
        .set("primaryExplosion", primary)
        .set("secondaryExplosion", secondary)
        .set("blastRadius", weap.blast_radius)
        .set("blastHurtsFiringShip", weap.hits_firing_ship)
        .set("detonateWhenShotExpires", weap.flak)
        .set("damageType", damage_type)
        .set("asteroidMiner", weap.asteroid_miner);
    o
}

fn projectile_weapon_parse(w: &Res<WeapRes>, space: &Space, base_weapon: &Obj) -> Result<Obj, String> {
    let weap = &w.r;
    let not_bay = not_bay_weapon_parse(w, space, base_weapon);
    let id = &w.meta.global_id;
    let animation: Obj = match weap.graphic {
        None => {
            not_found(&format!("wëap {} lists no graphic (Graphic -1)", id));
            default_animation()
        }
        Some(g) => match space.spin.local(&w.meta.writer_prefix, g as i64) {
            Some(spin) => match space.rled.local(&spin.meta.writer_prefix, spin.r.sprite_id as i64) {
                Some(rled) => {
                    let frames = rled
                        .r
                        .number_of_frames
                        .ok_or_else(|| "RangeError: Offset is outside the bounds of the DataView".to_string())?;
                    Obj::new()
                        .with("exitPoints", default_exit_points())
                        .with("blink", Json::Null)
                        .with("animationMode", Json::Null)
                        .with("weapDecay", 0)
                        .with("id", id)
                        .with("name", &w.meta.name)
                        .with("prefix", &w.meta.prefix)
                        .with("writerPrefix", &w.meta.writer_prefix)
                        .with(
                            "images",
                            Obj::new().with(
                                "baseImage",
                                Obj::new()
                                    .with("id", &rled.meta.global_id)
                                    .with("dataType", "SpriteSheetImage")
                                    .with("blendMode", if weap.translucent { 1 } else { 0 })
                                    .with("frames", Obj::new().with("normal", frames_index(0, frames as i64))),
                            ),
                        )
                }
                None => {
                    not_found(&format!("Missing rlëD id {} for spïn {}", spin.r.sprite_id, g));
                    default_animation()
                }
            },
            None => {
                not_found(&format!("Missing spïn id {} for wëap {}", g, id));
                default_animation()
            }
        },
    };
    let guidance = weap.guidance;
    let vulnerable_to: Vec<Json> =
        if weap.vulnerable_to_pd && guidance == "guided" { vec!["pointDefense".into()] } else { vec![] };
    let clamp = |n: i32| n.min(100).max(0);
    let jam: Vec<Json> = weap.jam_vuln.iter().map(|&v| Json::from(clamp(v))).collect();
    let turn = ship_turn_rate_conversion_factor();
    let mut o = not_bay;
    o.set("type", "ProjectileWeaponData")
        .set("guidance", guidance)
        .set("proxRadius", weap.prox_radius)
        .set("proxSafety", weap.prox_safety as f64 / FPS)
        .set("proxHitAll", weap.prox_hit_all)
        .set("trailParticles", particles(&weap.trail_particles, false))
        .set("hitParticles", particles(&weap.hit_particles, true))
        .set("animation", animation)
        .set("vulnerableTo", Json::Arr(vulnerable_to))
        .set("jamVulnerabilities", Json::Arr(jam))
        .set(
            "seeker",
            Obj::new()
                .with("passOverAsteroids", weap.pass_over_asteroids)
                .with("decoyedByAsteroids", weap.decoyed_by_asteroids)
                .with("confusedByInterference", weap.confused_by_interference)
                .with("turnsAwayIfJammed", weap.turns_away_if_jammed)
                .with("attackParentIfJammed", weap.attack_parent_if_jammed),
        )
        .set("decay", weap.decay.max(0))
        .set("falloff", weap.corona_falloff.max(0))
        .set("spinFrameInterval", if weap.spin_shots { 1.max(weap.spin_rate) } else { 0 })
        .set(
            "physics",
            Obj::new()
                .with("acceleration", 0)
                .with("armorRecharge", 0)
                .with("deionize", 0)
                .with("energy", 0)
                .with("energyRecharge", 0)
                .with("ionization", 0)
                .with("mass", 0)
                .with("shieldRecharge", 0)
                .with("speed", weap.speed as f64 * WEAP_SPEED_FACTOR)
                .with("turnRate", weap.turn_rate as f64 * turn)
                .with("shield", 0)
                .with("armor", weap.durability)
                .with("inertialess", guidance == "guided"),
        );
    Ok(o)
}

fn beam_weapon_parse(w: &Res<WeapRes>, space: &Space, base_weapon: &Obj) -> Obj {
    let weap = &w.r;
    let mut o = not_bay_weapon_parse(w, space, base_weapon);
    let decay = weap.decay.max(0);
    let on_screen_frames = if decay > 0 { weap.duration.max(weap.duration + 16 - weap.corona_falloff) } else { weap.duration };
    o.set("type", "BeamWeaponData")
        .set("guidance", weap.guidance)
        .set("decay", decay)
        .set("shotDuration", weap.duration as f64 * 1000.0 / BEAM_COUNT_RATE)
        .set("onScreenDuration", on_screen_frames as f64 * 1000.0 / BEAM_COUNT_RATE)
        .set(
            "beamAnimation",
            Obj::new()
                .with("lightningAmplitude", weap.lightning_amplitude)
                .with("lightningDensity", weap.lightning_density)
                .with("beamColor", weap.beam_color)
                .with("coronaColor", weap.corona_color)
                .with("coronaFalloff", weap.corona_falloff)
                .with("length", weap.beam_length)
                .with("width", weap.beam_width),
        );
    o
}

fn bay_weapon_parse(w: &Res<WeapRes>, space: &Space, base_weapon: &Obj) -> Obj {
    let ship_id = match space.ship.local(&w.meta.writer_prefix, w.r.ammo_type as i64) {
        Some(s) => s.meta.global_id.clone(),
        None => {
            not_found(&format!("Missing shïp {} for bay weapon {}", w.r.ammo_type, w.meta.global_id));
            "default".to_string()
        }
    };
    let mut o = base_weapon.clone();
    o.set("type", "BayWeaponData").set("guidance", "bay").set("shipID", ship_id);
    o
}

/// WeaponParse
pub fn weapon_parse(w: &Res<WeapRes>, space: &Space) -> Result<Obj, String> {
    let base = base_parse(&w.meta);
    let base_weapon = base_weapon_parse(w, space, &base);
    let g = w.r.guidance;
    if is_projectile(g) {
        projectile_weapon_parse(w, space, &base_weapon)
    } else if is_beam(g) {
        Ok(beam_weapon_parse(w, space, &base_weapon))
    } else if is_bay(g) {
        Ok(bay_weapon_parse(w, space, &base_weapon))
    } else {
        Err(format!("Unknown guidance type {} for wëap id {}", g, w.meta.global_id))
    }
}
