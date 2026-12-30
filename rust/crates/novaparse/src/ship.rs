//! Port of parsers/ship_parse.ts and parsers/shan_parse.ts.

use crate::flags::FlagMap;
use crate::json::{Json, Obj};
use crate::outfit::{built_in_ammo_outfit_id, built_in_weapon_outfit_id, SHIP_ACCELERATION_CONVERSION_FACTOR, SHIP_SPEED_CONVERSION_FACTOR, DEIONIZE_FRAME_RATE};
use crate::resources::{ShanRes, ShipRes};
use crate::space::{Res, Space};
use crate::weapon::{default_animation, default_animation_image, frames_index, is_bay, ship_turn_rate_conversion_factor};
use crate::{base_parse, not_found, FPS};
use std::collections::HashMap;

pub const DEIONIZE_ZERO_FALLBACK: i32 = 130;

/// ShanParse
pub fn shan_parse(shan: &Res<ShanRes>, space: &Space) -> Result<Obj, String> {
    let base = base_parse(&shan.meta);
    let s = &shan.r;
    let mut images = Obj::new().with("baseImage", default_animation_image());
    let animation_mode = ship_animation_mode(s);
    for (name, info) in &s.images {
        let Some(info) = info else { continue };
        let mut frames = Obj::new().with("normal", frames_index(0, s.frames_per as i64));
        let blend = if matches!(*name, "lightImage" | "glowImage" | "weapImage" | "shieldImage") { 1 } else { 0 };
        if s.extra_frame_purpose == "banking" {
            frames.set("left", frames_index(s.frames_per as i64, s.frames_per as i64));
            frames.set("right", frames_index(s.frames_per as i64 * 2, s.frames_per as i64));
        }
        match space.rled.local(&shan.meta.writer_prefix, info.id as i64) {
            None => {
                not_found(&format!(
                    "shän id {} has no corresponding rlëD for {}, which expects rlëD id {} to be available.",
                    shan.meta.global_id, name, info.id
                ));
                if *name == "baseImage" {
                    return Err(format!("Base image not found for rlëD id {}", info.id));
                }
                continue;
            }
            Some(rled) => {
                images.set(
                    name,
                    Obj::new()
                        .with("id", &rled.meta.global_id)
                        .with("dataType", "SpriteSheetImage")
                        .with("blendMode", blend)
                        .with("frames", frames),
                );
            }
        }
    }
    let ep = |t: usize| -> Json {
        Json::Arr(s.exit_points[t].iter().map(|p| Json::Arr(p.iter().map(|&v| v.into()).collect())).collect())
    };
    let exit_points = Obj::new()
        .with("gun", ep(0))
        .with("turret", ep(1))
        .with("guided", ep(2))
        .with("beam", ep(3))
        .with("upCompress", Json::Arr(s.up_compress.iter().map(|&v| v.into()).collect()))
        .with("downCompress", Json::Arr(s.down_compress.iter().map(|&v| v.into()).collect()));
    let mut out = base;
    out.set("images", images)
        .set("exitPoints", exit_points)
        .set("blink", blink_pattern(s))
        .set("animationMode", animation_mode)
        .set("weapDecay", 0.max(s.weap_decay));
    Ok(out)
}

fn ship_animation_mode(s: &ShanRes) -> Json {
    let purpose = match s.extra_frame_purpose {
        "folding" => "folding",
        "keyCarried" => "keyCarried",
        "animation" => "continuous",
        _ => return Json::Null,
    };
    Obj::new()
        .with("purpose", purpose)
        .with("baseSetCount", s.base_image().set_count)
        .with("framesPer", s.frames_per)
        .with("setsPerSecond", 30.0 / (if s.anim_delay == 0 { 1 } else { s.anim_delay }) as f64)
        .with("unfoldWhenFiring", s.unfold_when_firing)
        .with("stopWhenDisabled", s.stop_animation_when_disabled)
        .with("hideAltWhenDisabled", s.hide_alt_sprites_when_disabled)
        .with("hideLightsWhenDisabled", s.hide_lights_when_disabled)
        .into()
}

fn blink_pattern(s: &ShanRes) -> Json {
    let Some((mode, a, b, c, d)) = s.blink else { return Json::Null };
    match mode {
        "square" => Obj::new()
            .with("mode", "square")
            .with("onFrames", a)
            .with("offFrames", b)
            .with("blinksPerGroup", c)
            .with("groupDelayFrames", d)
            .into(),
        "triangle" => Obj::new()
            .with("mode", "triangle")
            .with("minIntensity", a)
            .with("riseRate", b)
            .with("maxIntensity", c)
            .with("fallRate", d)
            .into(),
        "random" => Obj::new()
            .with("mode", "random")
            .with("minIntensity", a)
            .with("maxIntensity", b)
            .with("changeDelayFrames", c)
            .into(),
        _ => Json::Null,
    }
}

pub fn interface_govt_id(g: i32) -> Option<i32> {
    if (2128..=2383).contains(&g) {
        Some(g - 2000)
    } else if (1128..=1383).contains(&g) {
        Some(g - 1000)
    } else if (128..=383).contains(&g) {
        Some(g)
    } else {
        None
    }
}

pub fn attributes_govt_id(g: i32) -> Option<i32> {
    if (1128..=1383).contains(&g) {
        Some(g - 1000)
    } else if (128..=383).contains(&g) {
        Some(g)
    } else {
        None
    }
}

fn escort_voice_for(voice_type: i32, snd: impl Fn(i64) -> Option<String>) -> Json {
    let ty = voice_type % 1000; // JS %: truncating, like Rust
    if voice_type < 0 || ty > 7 || voice_type >= 3000 {
        return Json::Null;
    }
    let set = |offset: i64| -> Vec<Json> {
        (0..10).filter_map(|i| snd(1000 + 100 * ty as i64 + offset + i).map(Json::from)).collect()
    };
    let ack = set(0);
    let target = set(10);
    let victory = set(20);
    if ack.len() + target.len() + victory.len() == 0 {
        return Json::Null;
    }
    Obj::new()
        .with("voiceType", voice_type)
        .with("acknowledge", Json::Arr(ack))
        .with("target", Json::Arr(target))
        .with("victory", Json::Arr(victory))
        .with("parity", if voice_type >= 2000 { "even" } else if voice_type >= 1000 { "odd" } else { "ship" })
        .into()
}

/// The NovaParse-level indexes ShipParse reads.
pub struct ShipMaps {
    pub pict: HashMap<String, String>,
    pub target_pict: HashMap<String, String>,
    pub weapon_outfit: HashMap<String, String>,
    pub ammo_outfit: HashMap<String, String>,
}

/// NovaParse.makeShipPictMap
pub fn make_ship_pict_map(space: &Space, target: bool, fallback: Option<&str>) -> HashMap<String, String> {
    let pict_id_of = |s: &ShipRes| if target { s.target_pict_id } else { s.pict_id };
    let base_image_global = |ship: &Res<ShipRes>| -> Option<Option<String>> {
        let shan = space.shan.local(&ship.meta.writer_prefix, ship.meta.id as i64)?;
        Some(space.rled.local(&shan.meta.writer_prefix, shan.r.base_image().id as i64).map(|r| r.meta.global_id.clone()))
    };
    let mut base_image_pict: HashMap<String, String> = HashMap::new();
    for (_, ship) in space.ship.iter() {
        let Some(pict) = space.pict.local(&ship.meta.writer_prefix, pict_id_of(&ship.r) as i64) else { continue };
        let Some(bi) = base_image_global(ship) else {
            not_found(&format!("shïp id {} missing shan", ship.meta.global_id));
            continue;
        };
        let Some(bi) = bi else { continue };
        base_image_pict.entry(bi).or_insert_with(|| pict.meta.global_id.clone());
    }
    let mut map = HashMap::new();
    for (gid, ship) in space.ship.iter() {
        if let Some(pict) = space.pict.local(&ship.meta.writer_prefix, pict_id_of(&ship.r) as i64) {
            map.insert(gid.clone(), pict.meta.global_id.clone());
        } else {
            let Some(bi) = base_image_global(ship) else { continue };
            let shared = bi.as_ref().and_then(|b| base_image_pict.get(b));
            if let Some(shared) = shared {
                map.insert(gid.clone(), shared.clone());
            } else if bi.is_none() {
                if let Some(f) = fallback {
                    map.insert(gid.clone(), f.to_string());
                }
            }
        }
    }
    map
}

fn shield_capacity(shield: i32) -> i32 {
    if shield < 0 {
        5 * -shield
    } else {
        shield
    }
}

fn ship_deionize(d: i32) -> i32 {
    if d == 0 {
        DEIONIZE_ZERO_FALLBACK
    } else {
        d
    }
}

/// installedOutfitMass
fn installed_outfit_mass(mass: i32, scales: bool, ship_mass: i32) -> f64 {
    let mass = mass as f64;
    if scales && mass > 0.0 {
        return mass.max((ship_mass as f64 * mass / 100.0).floor());
    }
    mass
}

fn add_count(outfits: &mut Obj, k: &str, n: f64) {
    let cur = match outfits.get(k) {
        Some(Json::Num(c)) => *c,
        _ => 0.0,
    };
    // `if (!outfits[k]) outfits[k] = 0; outfits[k] += n;`
    outfits.set(k, if cur == 0.0 { 0.0 } else { cur } + n);
}

/// ShipParse
pub fn ship_parse(ship: &Res<ShipRes>, space: &Space, maps: &ShipMaps, flags: &FlagMap) -> Result<Obj, String> {
    let s = &ship.r;
    let ns = ship.meta.writer_prefix.as_str();
    let id = ship.meta.global_id.as_str();
    let base = base_parse(&ship.meta);

    let desc_res = space.desc.local(ns, s.desc_id as i64);
    let desc = match desc_res {
        Some(d) => d.r.text.clone(),
        None => {
            not_found(&format!("No matching dësc for shïp of id {}", id));
            String::new()
        }
    };
    let pict_of_graphic =
        |g: i32| -> Option<String> { if g > 0 { space.pict.local(ns, g as i64).map(|p| p.meta.global_id.clone()) } else { None } };
    let info_pict = pict_of_graphic(desc_res.map(|d| d.r.graphic).unwrap_or(-1));
    let hire_desc = space.desc.local(ns, ship.meta.id as i64 - 128 + 14000);
    let hire_info_pict = pict_of_graphic(hire_desc.map(|d| d.r.graphic).unwrap_or(-1));

    let mut initial: Option<String> = None;
    if let Some(e) = s.initial_explosion {
        match space.boom.local(ns, e as i64) {
            Some(b) => initial = Some(b.meta.global_id.clone()),
            None => not_found(&format!("shïp id {} missing bööm of id {}", id, e)),
        }
    }
    let mut final_: Option<String> = None;
    if let Some(e) = s.final_explosion {
        match space.boom.local(ns, e as i64) {
            Some(b) => final_ = Some(b.meta.global_id.clone()),
            None => not_found(&format!("shïp id {} missing bööm of id {}", id, e)),
        }
    }
    let final_sparks: Option<String> =
        if s.final_explosion_sparks { space.boom.local(ns, 128).map(|b| b.meta.global_id.clone()) } else { None };

    let shan = space.shan.local(ns, ship.meta.id as i64);
    let sprite_frame_width = match shan {
        Some(sh) => space.rled.local(&sh.meta.writer_prefix, sh.r.base_image().id as i64).map(|r| r.r.size[0]).unwrap_or(0),
        None => 0,
    };
    let animation = match shan {
        Some(sh) => shan_parse(sh, space)?,
        None => {
            not_found(&format!("No matching shän for shïp of id {}", id));
            default_animation()
        }
    };

    let pict = match space.pict.local(ns, s.pict_id as i64) {
        Some(p) => p.meta.global_id.clone(),
        None => match maps.pict.get(id).filter(|p| !p.is_empty()) {
            Some(p) => p.clone(),
            None => {
                not_found(&format!("No matching PICT for ship of id {}", id));
                "default".to_string()
            }
        },
    };

    let mut outfits = Obj::new();
    let mut stock_weapons: Vec<Json> = Vec::new();
    for o in &s.outfits {
        match space.outf.local(ns, o.id as i64) {
            None => not_found(&format!("No matching oütf of id {} for ship of id {}", o.id, id)),
            Some(outfit) => add_count(&mut outfits, &outfit.meta.global_id, o.count as f64),
        }
    }
    for w in &s.weapons {
        let Some(weapon) = space.weap.local(ns, w.id as i64) else {
            not_found(&format!("No matching wëap of id {} for ship of id {}", w.id, id));
            continue;
        };
        let gid = weapon.meta.global_id.clone();
        let outfit_id = maps.weapon_outfit.get(&gid).cloned().unwrap_or_else(|| built_in_weapon_outfit_id(&gid));
        add_count(&mut outfits, &outfit_id, w.count as f64);
        let bay = is_bay(weapon.r.guidance);
        let fighters: Json = if bay {
            maps.ammo_outfit.get(&gid).cloned().unwrap_or_else(|| built_in_ammo_outfit_id(&gid)).into()
        } else {
            Json::Null
        };
        stock_weapons.push(
            Obj::new()
                .with("weapon", &gid)
                .with("outfit", &outfit_id)
                .with("count", w.count)
                .with("ammo", w.ammo)
                .with("fighters", fighters)
                .into(),
        );
        if w.ammo > 0 {
            let supply: Option<String> = if bay {
                Some(gid.clone())
            } else if weapon.r.ammo_type >= 0 && weapon.r.ammo_type <= 255 {
                space.weap.local(&weapon.meta.writer_prefix, weapon.r.ammo_type as i64 + 128).map(|x| x.meta.global_id.clone())
            } else {
                None
            };
            let ammo_outfit: Option<String> = match supply {
                Some(sup) => Some(maps.ammo_outfit.get(&sup).cloned().unwrap_or_else(|| built_in_ammo_outfit_id(&gid))),
                None => maps.ammo_outfit.get(&gid).cloned(),
            };
            if let Some(a) = ammo_outfit.filter(|a| !a.is_empty()) {
                add_count(&mut outfits, &a, w.ammo as f64);
            }
        }
    }

    let mut free_mass = s.free_space as f64;
    for (oid, count) in &outfits.0 {
        let Some(outfit) = space.outf.get(oid) else { continue };
        let Json::Num(count) = count else { unreachable!() };
        free_mass += installed_outfit_mass(outfit.r.mass, outfit.r.flags & 0x400 > 0, s.mass) * count;
    }

    let interface_govt: Option<String> =
        interface_govt_id(s.inherent_govt).and_then(|g| space.govt.local(ns, g as i64)).map(|g| g.meta.global_id.clone());
    let attributes_govt = attributes_govt_id(s.inherent_govt).and_then(|g| space.govt.local(ns, g as i64));

    let mut escort_upgrade_ship: Option<String> = None;
    if s.escort_upgrade_ship >= 128 {
        escort_upgrade_ship = space.ship.local(ns, s.escort_upgrade_ship as i64).map(|x| x.meta.global_id.clone());
        if escort_upgrade_ship.is_none() {
            not_found(&format!(
                "No matching shïp of id {} for the escort upgrade of ship of id {}",
                s.escort_upgrade_ship, id
            ));
        }
    }

    let jump_speed_mult = if s.flags_n & 0x1 != 0 {
        0.7
    } else if s.flags_n & 0x2 != 0 {
        1.3
    } else if s.flags_n & 0x4 != 0 {
        1.6
    } else {
        1.0
    };

    let has_default_mining_scoop = s.outfits.iter().any(|o| {
        space.outf.local(ns, o.id as i64).map(|x| x.r.functions.iter().any(|(n, _)| *n == "mining scoop")).unwrap_or(false)
    });
    let scoops = s.flags3_n & 0x2 != 0;

    let physics = Obj::new()
        .with("shield", shield_capacity(s.shield))
        .with("shieldRecharge", s.shield_recharge as f64 * FPS / 1000.0)
        .with("armor", s.armor)
        .with("armorRecharge", s.armor_recharge as f64 * FPS / 1000.0)
        .with("energy", s.energy)
        .with("energyRecharge", if s.energy_recharge == 0 { 0.0 } else { FPS / s.energy_recharge as f64 })
        .with("ionization", s.ionization)
        .with("deionize", ship_deionize(s.deionize) as f64 / 100.0 * DEIONIZE_FRAME_RATE)
        .with("speed", s.speed as f64 * SHIP_SPEED_CONVERSION_FACTOR)
        .with("acceleration", s.acceleration as f64 * SHIP_ACCELERATION_CONVERSION_FACTOR)
        .with("turnRate", s.turn_rate as f64 * ship_turn_rate_conversion_factor())
        .with("inertialess", s.flags2_n & 0x40 != 0)
        .with("mass", s.mass)
        .with("freeMass", free_mass)
        .with("freeCargo", s.cargo_space.abs())
        .with("maxGuns", s.max_guns)
        .with("maxTurrets", s.max_turrets)
        .with("jumpSpeedMult", jump_speed_mult)
        .with("canJumpWithoutSlowing", s.flags2_n & 0x20 != 0)
        .with("jumpDistanceMod", 0)
        .with("afterburner", 0)
        .with("multiJump", 0)
        .with("autoRefuel", false)
        .with("hyperspaceSpeedMod", 0)
        .with("ignoresGravity", s.flags3_n & 0x10 != 0);

    let target_pict: Option<String> = maps.target_pict.get(id).cloned();
    let vulnerable_to: Vec<Json> = if s.flags_n & 0x400 != 0 {
        vec!["planetType".into()]
    } else if s.flags2_n & 0x8 != 0 {
        vec!["normal".into(), "pointDefense".into()]
    } else {
        vec!["normal".into()]
    };
    let inh_jam: Vec<Json> = (0..4).map(|i| Json::from(attributes_govt.map(|g| g.r.inh_jam[i]).unwrap_or(0))).collect();
    let escort_voice = escort_voice_for(attributes_govt.map(|g| g.r.voice_type).unwrap_or(0), |sid| {
        space.snd.local(ns, sid).map(|x| x.meta.global_id.clone())
    });
    let pilot_desc = space.desc.local(ns, ship.meta.id as i64 - 128 + 14000).map(|d| d.r.text.clone()).unwrap_or_default();
    let f = s.flags_n;
    let f2 = s.flags2_n;
    let f3 = s.flags3_n;

    let mut out = Obj::new();
    out.set("physics", physics)
        .set("pict", pict)
        .set("infoPict", info_pict)
        .set("hireInfoPict", hire_info_pict)
        .set("targetPict", target_pict)
        .set("desc", desc)
        .set("outfits", outfits)
        .set("stockWeapons", Json::Arr(stock_weapons))
        .set("initialExplosion", initial)
        .set("finalExplosion", final_)
        .set("finalExplosionSparks", final_sparks)
        .set("deathDelay", s.death_delay as f64 / FPS)
        .set("largeExplosion", s.death_delay >= 60)
        .set("displayWeight", s.display_order)
        .set("animation", animation)
        .set("vulnerableTo", Json::Arr(vulnerable_to))
        .set("contribute", format!("0x{}", flags.resolve(ns, s.contribute)?.to_hex()))
        .set("require", format!("0x{}", flags.resolve(ns, s.require)?.to_hex()))
        .set("availability", &s.availability_ncb)
        .set("appearOn", &s.appear_on)
        .set("onPurchase", &s.on_purchase)
        .set("onCapture", &s.on_capture)
        .set("onRetire", &s.on_retire)
        .set("playerFuelRegen", f & 0x8 != 0)
        .set("noMassExpansions", s.cargo_space < 0)
        .set("buyRandom", s.buy_random)
        .set("hideIfAvailabilityFalse", f3 & 0x100 != 0)
        .set("hideIfRequireUnmet", f3 & 0x200 != 0)
        .set("excludeEqualDisplayWeight", f3 & 0x4000 != 0)
        .set("strength", s.strength)
        .set("inherentAI", s.inherent_ai)
        .set("inherentGovt", interface_govt.clone())
        .set("interfaceGovt", interface_govt)
        .set("inheritedCantBeHailed", attributes_govt.map(|g| g.r.cant_be_hailed).unwrap_or(false))
        .set("inheritedNoGreetings", attributes_govt.map(|g| g.r.no_distress_messages).unwrap_or(false))
        .set("inheritedJamming", Json::Arr(inh_jam))
        .set("escortVoice", escort_voice)
        .set("price", s.cost)
        .set("techLevel", s.tech_level)
        .set("hireRandom", s.hire_random)
        .set("escortType", s.escort_type)
        .set("escortUpgradeShip", escort_upgrade_ship)
        .set("escortUpgradeCost", s.escort_upgrade_cost)
        .set("escortSellValue", s.escort_sell_value)
        .set("shortName", &s.short_name)
        .set("longName", &s.long_name)
        .set("commName", &s.comm_name)
        .set("subtitle", &s.subtitle)
        .set("pilotDesc", pilot_desc)
        .set("disableArmorFraction", if f & 0x10 != 0 { 0.10 } else { 0.33 })
        .set("length", s.length)
        .set("spriteFrameWidth", sprite_frame_width)
        .set("crew", s.crew)
        .set("freeSpace", s.free_space)
        .set(
            "turretBlindSpots",
            Obj::new().with("front", f & 0x1000 != 0).with("sides", f & 0x2000 != 0).with("rear", f & 0x4000 != 0),
        )
        .set(
            "aiFlags",
            Obj::new()
                .with("swarms", f2 & 0x1 != 0)
                .with("prefersStandoff", f2 & 0x2 != 0)
                .with("runsAwayWhenOutOfAmmo", f2 & 0x80 != 0)
                .with("alwaysHasAfterburner", f & 0x40 != 0)
                .with("afterburnerAtAdvancedRating", f & 0x20 != 0)
                .with("destroysAsteroids", f3 & 0x1 != 0)
                .with("scoopsAsteroidDebris", scoops)
                .with("shuttlesBetweenStellars", scoops && !has_default_mining_scoop)
                .with(
                    "cloak",
                    Obj::new()
                        .with("onBurstReload", f2 & 0x100 != 0)
                        .with("whenRunningAway", f2 & 0x200 != 0)
                        .with("whenHyperspacing", f2 & 0x400 != 0)
                        .with("whenFlyingAround", f2 & 0x800 != 0)
                        .with("untilCloseToTarget", f2 & 0x1000 != 0)
                        .with("whenDocking", f2 & 0x2000 != 0)
                        .with("whenPreemptivelyAttacked", f2 & 0x4000 != 0),
                ),
        )
        .set("podCount", s.pod_count)
        .set("untargetable", f2 & 0x4 != 0)
        .set("targetShowsArmor", f & 0x100 != 0)
        .set("hideTargetHealth", f & 0x200 != 0);
    out.spread(&base);
    Ok(out)
}
