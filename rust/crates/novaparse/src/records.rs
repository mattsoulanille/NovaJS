//! Ports of the novaparse parsers for the simulation's other record types
//! (SimulationGameDataResources minus Ship/Weapon/Outfit/SpriteSheet):
//! asteroid_parse.ts, planet_parse.ts, system_parse.ts, govt_parse.ts,
//! dude_parse.ts, fleet_parse.ts, junk_parse.ts, oops_parse.ts,
//! misn_parse.ts, pers_parse.ts, cron_parse.ts, char_parse.ts,
//! rank_parse.ts, plus NovaParse.makeSystemBacklinkMap and novadatainterface
//! parseCommodityBasePrices.
//!
//! Lookups follow the TS id-space proxy: `x.idSpace.T[local]` is
//! `space.T.local(<x's writer prefix>, local)`. Diagnostics (console.warn
//! and the non-strict resourceIDNotFoundWarn) go through `not_found`; the
//! only throws are the TS ones (a flët without a lead ship, a përs without
//! a ship, an unallocated flag bit).

use crate::flags::FlagMap;
use crate::json::{Json, Obj};
use crate::ncb::is_js_space;
use crate::not_found;
use crate::resources::*;
use crate::space::{Meta, OMap, Res, Space};
use crate::weapon::{default_animation_image, default_exit_points, frames_index};
use crate::{base_parse, Record};
use std::collections::HashMap;

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

fn nums(v: &[i32]) -> Json {
    Json::Arr(v.iter().map(|&n| Json::from(n)).collect())
}

fn strs(v: &[String]) -> Json {
    Json::Arr(v.iter().map(|s| Json::from(s.as_str())).collect())
}

/// `idSpace.T[local]?.globalID ?? null`
fn gid<T>(map: &OMap<Res<T>>, ns: &str, local: i64) -> Option<String> {
    map.local(ns, local).map(|r| r.meta.global_id.clone())
}

/// `idSpace["STR#"][id]?.strings`
fn strn<'a>(space: &'a Space, ns: &str, id: i64) -> Option<&'a Vec<String>> {
    space.strn.local(ns, id).map(|r| &r.r.strings)
}

/// A JS array index `arr[i]` (undefined for a negative or past-the-end i).
fn at(v: &[String], i: i64) -> Option<&String> {
    if i < 0 {
        None
    } else {
        v.get(i as usize)
    }
}

/// Drop blank and "*" entries (Nova's unused STR# slot).
fn used_lines(v: &[String]) -> Vec<String> {
    v.iter().filter(|l| js_trim(l) != "" && js_trim(l) != "*").cloned().collect()
}

fn sprite_image(id: &str, frames: i64) -> Obj {
    Obj::new()
        .with("id", id)
        .with("dataType", "SpriteSheetImage")
        .with("blendMode", 0)
        .with("frames", Obj::new().with("normal", frames_index(0, frames)))
}

// ---------------------------------------------------------------- röid

const ASTEROID_SPIN_OFFSET: i64 = 800 - 128;

/// debrisSpinFor
fn debris_spin_for(roid_id: i64) -> i64 {
    let family = (roid_id - 128).div_euclid(4);
    501 + family.clamp(0, 3)
}

fn animation_from_spin(space: &Space, ns: &str, spin_id: i64, base: &Obj, roid_gid: &str) -> Result<Obj, String> {
    let mut image = default_animation_image();
    match space.spin.local(ns, spin_id) {
        Some(spin) => match space.rled.local(&spin.meta.writer_prefix, spin.r.sprite_id as i64) {
            Some(rled) => {
                let n = rled
                    .r
                    .number_of_frames
                    .ok_or_else(|| "RangeError: Offset is outside the bounds of the DataView".to_string())?;
                image = sprite_image(&rled.meta.global_id, n as i64);
            }
            None => not_found(&format!(
                "Missing rlëD {} for spïn {} used by röid {}",
                spin.r.sprite_id, spin_id, roid_gid
            )),
        },
        None => not_found(&format!("Missing spïn {} for röid {}", spin_id, roid_gid)),
    }
    let mut o = base.clone();
    o.set("images", Obj::new().with("baseImage", image))
        .set("exitPoints", default_exit_points())
        .set("blink", Json::Null)
        .set("animationMode", Json::Null)
        .set("weapDecay", 0);
    Ok(o)
}

pub fn asteroid_parse(roid: &Res<RoidRes>, space: &Space) -> Record {
    let m = &roid.meta;
    let r = &roid.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = m.id as i64;
    let animation = animation_from_spin(space, ns, id + ASTEROID_SPIN_OFFSET, &base, &m.global_id)?;

    let mut yield_type = Json::Null;
    let mut debris_spin: Option<i64> = None;
    if r.yield_type >= 0 && r.yield_type <= 5 {
        yield_type = format!("cargo:{}", r.yield_type).into();
        debris_spin = Some(debris_spin_for(id));
    } else if r.yield_type >= 1000 {
        let junk_id = r.yield_type as i64 - 1000 + 128;
        yield_type = match space.junk.local(ns, junk_id) {
            Some(j) => format!("junk:{}", j.meta.global_id).into(),
            None => {
                not_found(&format!("Missing jünk {} for röid {}", junk_id, m.global_id));
                format!("junk:{}", junk_id).into()
            }
        };
        debris_spin = Some(debris_spin_for(id));
    }
    let debris_animation = match debris_spin {
        Some(s) => {
            let mut b = base.clone();
            b.set("id", format!("{} debris", m.global_id));
            Json::Obj(animation_from_spin(space, ns, s, &b, &m.global_id)?)
        }
        None => Json::Null,
    };

    let mut fragments = Vec::new();
    for &f in &r.frag_types {
        match space.roid.local(ns, f as i64) {
            Some(fr) => fragments.push(Json::from(&fr.meta.global_id)),
            None => not_found(&format!("Missing röid {} for fragment of röid {}", f, m.global_id)),
        }
    }

    let mut explosion = Json::Null;
    if r.explode_type >= 0 {
        let boom_id = (r.explode_type % 1000) as i64 + 128;
        match space.boom.local(ns, boom_id) {
            Some(b) => explosion = Json::from(&b.meta.global_id),
            None => not_found(&format!("Missing bööm {} for röid {}", boom_id, m.global_id)),
        }
    }

    let mut o = base;
    o.set("animation", animation)
        .set("strength", r.strength)
        .set("frameRate", r.spin_rate as f64 * 30.0 / 100.0)
        .set("yieldType", yield_type)
        .set("yieldQuantity", r.yield_quantity)
        .set("debrisAnimation", debris_animation)
        .set("fragments", Json::Arr(fragments))
        .set("fragmentCount", r.frag_count.max(0))
        .set("explosion", explosion)
        .set("particles", Obj::new().with("count", r.particle_count).with("color", r.particle_color))
        .set("mass", r.mass);
    Ok(o)
}

// ---------------------------------------------------------------- spöb

/// decodeDefenseCount: (count, waveSize)
pub fn decode_defense_count(def_count: i32) -> Option<(i64, Option<i64>)> {
    if def_count < 1000 {
        return if def_count > 0 { Some((def_count as i64, None)) } else { None };
    }
    let wave_size = (def_count % 10) as i64;
    let leading = (def_count / 10) as i64;
    let digits = leading.to_string().len() as u32;
    let count = leading - 10i64.pow(digits - 1);
    if count <= 0 {
        return None;
    }
    Some((count, if wave_size == 0 { None } else { Some(wave_size) }))
}

fn linear_stellar_graphic(ty: i32) -> i32 {
    let g = ty + 2000;
    if g > 2058 {
        g - 1
    } else {
        g
    }
}

pub fn planet_parse(spob: &Res<SpobRes>, space: &Space) -> Record {
    let m = &spob.meta;
    let s = &spob.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = &m.global_id;

    let desc = match space.desc.local(ns, s.landing_desc_id as i64) {
        Some(d) => d.r.text.clone(),
        None => {
            not_found(&format!("No matching dësc for spöb of id {}", id));
            String::new()
        }
    };

    let custom_pict_set = s.landing_pict_id >= 128 && s.landing_pict_id != 65535;
    let mut pict = if custom_pict_set { space.pict.local(ns, s.landing_pict_id as i64) } else { None };
    if custom_pict_set && pict.is_none() {
        not_found(&format!(
            "No matching custom landing PICT of id {} for spöb of id {}; falling back to the standard landscape",
            s.landing_pict_id, id
        ));
    }
    if pict.is_none() {
        pict = space.pict.local(ns, 10000 + s.ty as i64);
    }
    let pict_id = match pict {
        Some(p) => p.meta.global_id.clone(),
        None => {
            not_found(&format!("No matching PICT for spöb of id {}", id));
            "default".to_string()
        }
    };

    let spin = space.spin.local(ns, 1000 + s.ty as i64);
    let rled_graphic_id = match spin {
        Some(sp) => sp.r.sprite_id,
        None => s.graphic,
    };
    let rled = space.rled.local(ns, rled_graphic_id as i64);
    let rled_id = match rled {
        Some(r) => r.meta.global_id.clone(),
        None => {
            not_found(&format!("No matching rlëd id {} for spöb of id {}", rled_graphic_id, id));
            "default".to_string()
        }
    };
    let sprite_frame_size: [i32; 2] = match (rled, spin) {
        (Some(r), _) => r.r.size,
        (None, Some(sp)) => sp.r.sprite_size,
        _ => [50, 50],
    };

    let mut gate = Json::Null;
    if s.is_hypergate || s.is_wormhole {
        let mut dest = Vec::new();
        for &l in &s.hyperlinks {
            match space.spob.local(ns, l as i64) {
                Some(p) => dest.push(Json::from(&p.meta.global_id)),
                None => not_found(&format!("No corresponding spöb {} for hyperlink from spöb {}", l, id)),
            }
        }
        let angle = s.ambient_sound;
        let emergence = if (0..=359).contains(&angle) { Json::from(angle) } else { Json::Null };
        gate = Obj::new()
            .with("kind", if s.is_hypergate { "hypergate" } else { "wormhole" })
            .with("destinations", Json::Arr(dest))
            .with("emergenceAngle", emergence)
            .into();
    }

    let animation = Obj::new()
        .with("exitPoints", default_exit_points())
        .with("blink", Json::Null)
        .with("animationMode", Json::Null)
        .with("weapDecay", 0)
        .with("id", id)
        .with("name", &m.name)
        .with("prefix", &m.prefix)
        .with("writerPrefix", &m.writer_prefix)
        .with("images", Obj::new().with("baseImage", sprite_image(&rled_id, 1)));

    let govt: Option<String> = if s.government >= 128 { gid(&space.govt, ns, s.government as i64) } else { None };

    let tier_of = |nibble: i64| -> Json {
        match nibble & 0x7 {
            1 => "low".into(),
            2 => "med".into(),
            4 => "high".into(),
            _ => Json::Null,
        }
    };
    let trade_tiers: Vec<Json> = [28, 24, 20, 16, 12, 8].iter().map(|&sh| tier_of(s.flags >> sh)).collect();

    let bar_desc_res = space.desc.local(ns, m.id as i64 - 128 + 10000);
    let bar_desc = bar_desc_res.map(|d| d.r.text.clone()).unwrap_or_default();
    let bar_graphic = bar_desc_res.map(|d| d.r.graphic).unwrap_or(-1);
    let bar_pict: Option<String> = if bar_graphic >= 0 { gid(&space.pict, ns, bar_graphic as i64) } else { None };

    let mut spaceport_sound: Option<String> = None;
    if gate == Json::Null && s.ambient_sound >= 128 {
        spaceport_sound = gid(&space.snd, ns, s.ambient_sound as i64);
        if spaceport_sound.is_none() {
            not_found(&format!("No matching snd {} for spöb ambient sound of id {}", s.ambient_sound, id));
        }
    }

    let mut defense = Json::Null;
    let dc = decode_defense_count(s.defense_count);
    if s.defense_dude >= 128 {
        if let Some((count, wave)) = dc {
            match space.dude.local(ns, s.defense_dude as i64) {
                Some(d) => {
                    defense = Obj::new()
                        .with("dude", &d.meta.global_id)
                        .with("count", count)
                        .with("waveSize", wave)
                        .into()
                }
                None => not_found(&format!("Missing düde id {} for the defence fleet of spöb {}", s.defense_dude, id)),
            }
        }
    }

    let mut weapon = Json::Null;
    if s.weapon >= 128 {
        match space.weap.local(ns, s.weapon as i64) {
            Some(w) => {
                weapon = Obj::new()
                    .with("id", &w.meta.global_id)
                    .with("firesOnlyWhenProvoked", s.flags2 & 0x0200 != 0)
                    .into()
            }
            None => not_found(&format!("Missing wëap id {} for spöb {}", s.weapon, id)),
        }
    }

    let tribute = if s.tribute > 0 { s.tribute } else { 1000 * s.tech_level };

    let mut dead_graphic: Option<String> = None;
    if s.dead_type >= 0 {
        let dead_rled = match space.spin.local(ns, 1000 + s.dead_type as i64) {
            Some(sp) => sp.r.sprite_id,
            None => linear_stellar_graphic(s.dead_type),
        };
        dead_graphic = gid(&space.rled, ns, dead_rled as i64);
        if dead_graphic.is_none() {
            not_found(&format!("Missing rlëD id {} for the destroyed graphic of spöb {}", dead_rled, id));
        }
    }

    let mut explosion: Option<String> = None;
    if let Some(e) = s.explosion {
        if e >= 128 {
            explosion = gid(&space.boom, ns, e as i64);
            if explosion.is_none() {
                not_found(&format!("Missing bööm id {} for spöb {}", e, id));
            }
        }
    }
    let explosion_sparks: Option<String> =
        if explosion.is_some() && s.explosion_sparks { gid(&space.boom, ns, 128) } else { None };

    let domination = Obj::new()
        .with("tribute", tribute)
        .with("alwaysDominated", s.flags2 & 0x0020 != 0)
        .with("onDominate", &s.on_dominate)
        .with("onRelease", &s.on_release);
    let destruction = Obj::new()
        .with("strength", if s.strength > 0 { Json::from(s.strength) } else { Json::Null })
        .with("startsDestroyed", s.flags2 & 0x0040 != 0)
        .with("deadGraphic", dead_graphic)
        .with("animateOnlyWhenDestroyed", s.flags2 & 0x0080 != 0)
        .with("regenerationDays", if s.dead_time >= 0 { Json::from(s.dead_time) } else { Json::Null })
        .with("explosion", explosion)
        .with("explosionSparks", explosion_sparks)
        .with("onDestroy", &s.on_destroy)
        .with("onRegen", &s.on_regen);

    let type_description = strn(space, ns, 1100).and_then(|v| at(v, s.ty as i64)).cloned().unwrap_or_default();
    let f = s.flags;
    let flags = Obj::new()
        .with("canLand", f & 0x1 != 0)
        .with("hasCommodityExchange", f & 0x2 != 0)
        .with("hasOutfitter", f & 0x4 != 0)
        .with("hasShipyard", f & 0x8 != 0)
        .with("isStation", f & 0x10 != 0)
        .with("uninhabited", f & 0x20 != 0)
        .with("hasBar", f & 0x40 != 0)
        .with("landOnlyIfDestroyed", f & 0x80 != 0)
        .with("buysAnyOutfit", s.flags2 & 0x400 != 0);
    let special_tech: Vec<i32> = s.special_tech.iter().copied().filter(|&t| t > 0).collect();
    let physics = Obj::new()
        .with("shield", 1000)
        .with("shieldRecharge", 1000)
        .with("armor", 1000)
        .with("armorRecharge", 1000)
        .with("acceleration", 0)
        .with("speed", 0)
        .with("deionize", 0)
        .with("energy", 0)
        .with("energyRecharge", 0)
        .with("ionization", 0)
        .with("mass", 0)
        .with("turnRate", 0)
        .with("inertialess", true);

    let mut o = base;
    o.set("landingDesc", desc)
        .set("landingPict", pict_id)
        .set("animation", animation)
        .set("spriteFrameSize", nums(&sprite_frame_size))
        .set("typeDescription", type_description)
        .set("govt", govt)
        .set("minStatus", s.min_status)
        .set("flags", flags)
        .set("techLevel", s.tech_level)
        .set("specialTech", nums(&special_tech))
        .set("tradeTiers", Json::Arr(trade_tiers))
        .set("barDesc", bar_desc)
        .set("barPict", bar_pict)
        .set("animationDelay", s.animation_delay)
        .set("firstFrameBias", s.frame0_bias.max(1))
        .set("firstFrameBetween", s.flags2 & 0x0001 != 0)
        .set("randomFrameOrder", s.flags2 & 0x0002 != 0)
        .set("spaceportSound", spaceport_sound)
        .set("loopSpaceportSound", s.flags2 & 0x0010 != 0)
        .set("vulnerableTo", Json::Arr(vec!["planetBuster".into()]))
        .set("physics", physics)
        .set("position", nums(&s.position))
        .set("gate", gate)
        .set("landingFee", s.landing_fee)
        .set("defense", defense)
        .set("weapon", weapon)
        .set("domination", domination)
        .set("destruction", destruction)
        .set("deadly", s.flags2 & 0x0100 != 0)
        .set("gravity", s.gravity);
    Ok(o)
}

// ---------------------------------------------------------------- sÿst

/// NovaParse.makeSystemBacklinkMap: for each system, the OTHER systems that
/// name it in their own links, sorted (JS default sort).
pub fn make_system_backlink_map(space: &Space) -> HashMap<String, Vec<String>> {
    let mut back: HashMap<String, Vec<String>> = HashMap::new();
    for (_, sys) in space.syst.iter() {
        for &l in &sys.r.links {
            let Some(t) = space.syst.local(&sys.meta.writer_prefix, l as i64) else { continue };
            if t.meta.global_id == sys.meta.global_id {
                continue;
            }
            let v = back.entry(t.meta.global_id.clone()).or_default();
            if !v.contains(&sys.meta.global_id) {
                v.push(sys.meta.global_id.clone());
            }
        }
    }
    for v in back.values_mut() {
        v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    }
    back
}

fn spawn_list<T>(map: &OMap<Res<T>>, ns: &str, entries: &[(i32, i32)], key: &str, what: &str, sys: &str) -> Json {
    let mut out = Vec::new();
    for &(id, chance) in entries {
        match map.local(ns, id as i64) {
            Some(r) => out.push(Obj::new().with("id", &r.meta.global_id).with(key, chance).into()),
            None => not_found(&format!("Missing {} id {} for sÿst {}", what, id, sys)),
        }
    }
    Json::Arr(out)
}

pub fn system_parse(syst: &Res<SystRes>, space: &Space, backlinks: &HashMap<String, Vec<String>>) -> Record {
    let m = &syst.meta;
    let s = &syst.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = &m.global_id;

    let mut links: Vec<String> = Vec::new();
    for &l in &s.links {
        match space.syst.local(ns, l as i64) {
            Some(t) => links.push(t.meta.global_id.clone()),
            None => not_found(&format!("No corresponding system {} for link from {}", l, id)),
        }
    }
    let mut declared: Vec<String> = links.clone();
    if let Some(others) = backlinks.get(id) {
        for o in others {
            if !declared.contains(o) {
                declared.push(o.clone());
                links.push(o.clone());
            }
        }
    }

    let mut planets = Vec::new();
    for &p in &s.spobs {
        match space.spob.local(ns, p as i64) {
            Some(r) => planets.push(r.meta.global_id.clone()),
            None => not_found(&format!("Missing spöb id {} for sÿst {}", p, id)),
        }
    }

    let mut asteroid_types = Vec::new();
    if s.asteroids > 0 {
        for bit in 0..16 {
            if s.asteroid_types & (1 << bit) == 0 {
                continue;
            }
            match space.roid.local(ns, 128 + bit as i64) {
                Some(r) => asteroid_types.push(r.meta.global_id.clone()),
                None => not_found(&format!("Missing röid {} for sÿst {}", 128 + bit, id)),
            }
        }
    }

    let dudes = spawn_list(&space.dude, ns, &s.dudes, "weight", "düde", id);
    let fleets = spawn_list(&space.flet, ns, &s.fleets, "weight", "flët", id);
    let persons = spawn_list(&space.pers, ns, &s.persons, "chance", "përs", id);

    let mut govt: Option<String> = None;
    if s.govt >= 128 {
        govt = gid(&space.govt, ns, s.govt as i64);
        if govt.is_none() {
            not_found(&format!("Missing gövt id {} for sÿst {}", s.govt, id));
        }
    }

    let mut reinforcements = Json::Null;
    if s.reinforcement_fleet >= 128 {
        match space.flet.local(ns, s.reinforcement_fleet as i64) {
            Some(f) => {
                reinforcements = Obj::new()
                    .with("fleet", &f.meta.global_id)
                    .with("delayFrames", s.reinforcement_time)
                    .with("regenerationDays", s.reinforcement_interval)
                    .into()
            }
            None => not_found(&format!(
                "Missing flët id {} for the reinforcement fleet of sÿst {}",
                s.reinforcement_fleet, id
            )),
        }
    }

    // `strings[messageBuoy - 1] || null`: "" and undefined are both null.
    let message_buoy = strn(space, ns, 1000)
        .and_then(|v| at(v, s.message_buoy as i64 - 1))
        .filter(|t| !t.is_empty())
        .cloned();

    let mut o = base;
    o.set("links", strs(&links))
        .set("position", nums(&s.position))
        .set("planets", strs(&planets))
        .set("asteroids", s.asteroids)
        .set("asteroidTypes", strs(&asteroid_types))
        .set("murk", s.murk)
        .set("interference", s.interference)
        .set("backgroundColor", s.background_color)
        .set("visibility", &s.visibility)
        .set("dudes", dudes)
        .set("fleets", fleets)
        .set("persons", persons)
        .set("avgShips", s.avg_ships)
        .set("messageBuoy", message_buoy)
        .set("govt", govt)
        .set("reinforcements", reinforcements);
    Ok(o)
}

// ---------------------------------------------------------------- gövt

pub fn govt_parse(govt: &Res<GovtRes>, space: &Space, flags: &FlagMap) -> Record {
    let m = &govt.meta;
    let g = &govt.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let greeting = 7000 + (m.id as i64 - 128);
    let comm_greetings = strn(space, ns, greeting).map(|v| used_lines(v)).unwrap_or_default();
    let f = g.flags;
    let f2 = g.flags2;
    let fl = Obj::new()
        .with("xenophobic", f & 0x0001 != 0)
        .with("attacksPlayerIfCriminal", f & 0x0002 != 0)
        .with("alwaysAttacksPlayer", f & 0x0004 != 0)
        .with("playerShotsPassThrough", f & 0x0008 != 0)
        .with("warshipsRetreatAt25", f & 0x0010 != 0)
        .with("ignoredByOtherNosyGovts", f & 0x0020 != 0)
        .with("neverAttacksPlayer", f & 0x0040 != 0)
        .with("freightersHalfJamming", f & 0x0080 != 0)
        .with("persShipsImmortal", f & 0x0100 != 0)
        .with("warshipsTakeBribes", f & 0x0200 != 0)
        .with("cantBeHailed", f & 0x0400 != 0)
        .with("startsDisabled", f & 0x0800 != 0)
        .with("plundersBeforeDestroying", f & 0x1000 != 0)
        .with("freightersTakeBribes", f & 0x2000 != 0)
        .with("planetsTakeBribes", f & 0x4000 != 0)
        .with("largerBribes", f & 0x8000 != 0);
    let fl2 = Obj::new()
        .with("noAssistOrMercy", f2 & 0x0001 != 0)
        .with("minorMapBoundaries", f2 & 0x0002 != 0)
        .with("noMapBoundaries", f2 & 0x0004 != 0)
        .with("noDistressMessages", f2 & 0x0008 != 0)
        .with("roadsideAssistance", f2 & 0x0010 != 0)
        .with("doesntUseHypergates", f2 & 0x0020 != 0)
        .with("prefersHypergates", f2 & 0x0040 != 0)
        .with("prefersWormholes", f2 & 0x0080 != 0);
    let require = flags.resolve(ns, g.require)?.to_dec();
    let news_pic: Option<String> = if g.news_pic >= 128 { gid(&space.pict, ns, g.news_pic as i64) } else { None };
    let status_bar: Option<String> = if g.interface >= 128 { gid(&space.intf, ns, g.interface as i64) } else { None };

    let mut o = base;
    o.set("classes", nums(&g.classes))
        .set("allies", nums(&g.allies))
        .set("enemies", nums(&g.enemies))
        .set("maxOdds", g.max_odds)
        .set("skillMult", g.skill_mult)
        .set("inhJam", nums(&g.inh_jam))
        .set("crimeTol", g.crime_tol)
        .set("scanFine", g.scan_fine)
        .set("scanMask", g.scan_mask)
        .set("smugglePenalty", g.smug_penalty)
        .set("disablePenalty", g.disab_penalty)
        .set("boardPenalty", g.board_penalty)
        .set("killPenalty", g.kill_penalty)
        .set("shootPenalty", g.shoot_penalty)
        .set("initialRecord", g.initial_rec)
        .set("flags", fl)
        .set("flags2", fl2)
        .set("commName", &g.comm_name)
        .set("targetCode", &g.target_code)
        .set("mediumName", &g.medium_name)
        .set("color", g.color)
        .set("shipColor", g.ship_color)
        .set("require", require)
        .set("voiceType", g.voice_type)
        .set("newsPic", news_pic)
        .set("statusBar", status_bar)
        .set("commGreetings", strs(&comm_greetings));
    Ok(o)
}

// ---------------------------------------------------------------- düde

pub fn dude_parse(dude: &Res<DudeRes>, space: &Space) -> Record {
    let m = &dude.meta;
    let d = &dude.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let mut ships = Vec::new();
    for &(id, p) in &d.ships {
        match space.ship.local(ns, id as i64) {
            Some(s) => ships.push(Obj::new().with("id", &s.meta.global_id).with("weight", p).into()),
            None => not_found(&format!("Missing shïp id {} for düde {}", id, m.global_id)),
        }
    }
    let mut govt: Option<String> = None;
    if d.govt >= 128 {
        govt = gid(&space.govt, ns, d.govt as i64);
        if govt.is_none() {
            not_found(&format!("Missing gövt id {} for düde {}", d.govt, m.global_id));
        }
    }
    let mut advice: Vec<String> = Vec::new();
    if d.info_types & 0x4000 != 0 {
        let sid = 7500 + (d.info_types & 0x0fff) as i64;
        match strn(space, ns, sid) {
            Some(v) => advice = used_lines(v),
            None => not_found(&format!("Missing STR# id {} for the specific advice of düde {}", sid, m.global_id)),
        }
    }
    let mut o = base;
    o.set("aiType", d.ai_type)
        .set("govt", govt)
        .set("ships", Json::Arr(ships))
        .set(
            "hailInfo",
            Obj::new()
                .with("goodPrices", d.info_types & 0x1000 != 0)
                .with("disasterInfo", d.info_types & 0x2000 != 0)
                .with("genericGovtHail", d.info_types & 0x8000 != 0)
                .with("specificAdvice", strs(&advice)),
        )
        .set("immuneToPlayer", d.immune_to_player)
        .set("booty", d.flags & DUDE_BOOTY_MASK);
    Ok(o)
}

/// novadatainterface dude_data.ts DUDE_BOOTY_MASK
pub const DUDE_BOOTY_MASK: i32 = 0x007f;

// ---------------------------------------------------------------- flët / përs LinkSyst

const GOVT_RANGES: [(i32, &str); 4] =
    [(10000, "govtSystems"), (15000, "allySystems"), (20000, "notGovtSystems"), (25000, "enemySystems")];

fn link_syst_common(v: i32, space: &Space, ns: &str, what: &str, id: &str) -> Option<Json> {
    if (128..=2175).contains(&v) {
        return Some(match space.syst.local(ns, v as i64) {
            Some(s) => Obj::new().with("type", "system").with("id", &s.meta.global_id).into(),
            None => {
                not_found(&format!("Missing sÿst id {} for {} {} LinkSyst", v, what, id));
                Obj::new().with("type", "any").into()
            }
        });
    }
    None
}

fn link_syst_govt(v: i32, space: &Space, ns: &str, what: &str, id: &str) -> Option<Json> {
    for (start, ty) in GOVT_RANGES {
        if v >= start && v <= start + 255 {
            let govt_id = 128 + v - start;
            return Some(match space.govt.local(ns, govt_id as i64) {
                Some(g) => Obj::new().with("type", ty).with("govt", &g.meta.global_id).into(),
                None => {
                    not_found(&format!("Missing gövt id {} for {} {} LinkSyst", govt_id, what, id));
                    Obj::new().with("type", "any").into()
                }
            });
        }
    }
    None
}

pub fn fleet_parse(fleet: &Res<FletRes>, space: &Space) -> Record {
    let m = &fleet.meta;
    let f = &fleet.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = &m.global_id;
    let lead = space
        .ship
        .local(ns, f.lead_ship as i64)
        .ok_or_else(|| format!("Missing lead shïp id {} for flët {}", f.lead_ship, id))?;
    let mut escorts = Vec::new();
    for &(eid, min, max) in &f.escorts {
        let Some(s) = space.ship.local(ns, eid as i64) else {
            not_found(&format!("Missing escort shïp id {} for flët {}", eid, id));
            continue;
        };
        if max <= 0 {
            continue;
        }
        escorts.push(Obj::new().with("id", &s.meta.global_id).with("min", min.max(0)).with("max", max).into());
    }
    let mut govt: Option<String> = None;
    if f.govt >= 128 {
        govt = gid(&space.govt, ns, f.govt as i64);
        if govt.is_none() {
            not_found(&format!("Missing gövt id {} for flët {}", f.govt, id));
        }
    }
    let link = link_syst_common(f.link_syst, space, ns, "flët", id)
        .or_else(|| link_syst_govt(f.link_syst, space, ns, "flët", id))
        .unwrap_or_else(|| Obj::new().with("type", "any").into());
    let mut o = base;
    o.set("leadShip", &lead.meta.global_id)
        .set("escorts", Json::Arr(escorts))
        .set("govt", govt)
        .set("linkSyst", link)
        .set("appearOn", &f.appear_on);
    Ok(o)
}

// ---------------------------------------------------------------- jünk / öops

pub fn junk_parse(junk: &Res<JunkRes>, space: &Space) -> Record {
    let m = &junk.meta;
    let j = &junk.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let resolve = |ids: &[i32]| -> Json {
        let mut out = Vec::new();
        for &i in ids {
            match space.spob.local(ns, i as i64) {
                Some(s) => out.push(Json::from(&s.meta.global_id)),
                None => not_found(&format!("No spöb {} for jünk {} trade location", i, m.global_id)),
            }
        }
        Json::Arr(out)
    };
    let mut o = base;
    o.set("soldAt", resolve(&j.sold_at))
        .set("boughtAt", resolve(&j.bought_at))
        .set("basePrice", j.base_price)
        .set("multiplies", j.flags & 0x0001 != 0)
        .set("decays", j.flags & 0x0002 != 0)
        .set("scanMask", j.scan_mask)
        .set("lcName", &j.lc_name)
        .set("abbrev", &j.abbrev)
        .set("buyOn", &j.buy_on)
        .set("sellOn", &j.sell_on);
    Ok(o)
}

pub fn oops_parse(oops: &Res<OopsRes>, space: &Space) -> Record {
    let m = &oops.meta;
    let p = &oops.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let mut stellar: Option<String> = None;
    if p.stellar >= 128 {
        stellar = gid(&space.spob, ns, p.stellar as i64);
        if stellar.is_none() {
            not_found(&format!("No spöb {} for öops {} stellar", p.stellar, m.global_id));
        }
    }
    let mut o = base;
    o.set("stellar", stellar)
        .set("appliesToAll", p.stellar == -1)
        .set("commodity", p.commodity)
        .set("priceDelta", p.price_delta)
        .set("duration", p.duration)
        .set("freq", p.freq)
        .set("activateOn", &p.activate_on);
    Ok(o)
}

// ---------------------------------------------------------------- mïsn

fn desc_text(space: &Space, ns: &str, id: i64) -> String {
    if id < 0 {
        return String::new();
    }
    space.desc.local(ns, id).map(|d| d.r.text.clone()).unwrap_or_default()
}

fn desc_graphic(space: &Space, ns: &str, id: i64) -> Option<String> {
    if id < 0 {
        return None;
    }
    let g = space.desc.local(ns, id).map(|d| d.r.graphic).unwrap_or(-1);
    if g < 0 {
        return None;
    }
    gid(&space.pict, ns, g as i64)
}

fn ranged<T>(map: &OMap<Res<T>>, ns: &str, v: i32, lo: i32, hi: i32) -> Option<String> {
    if v < lo || v > hi {
        return None;
    }
    gid(map, ns, v as i64)
}

fn str_list(space: &Space, ns: &str, id: i32) -> Json {
    if id < 128 {
        return Json::Arr(vec![]);
    }
    strs(strn(space, ns, id as i64).map(|v| v.as_slice()).unwrap_or(&[]))
}

pub fn misn_parse(misn: &Res<MisnRes>, space: &Space, flags: &FlagMap) -> Record {
    let m = &misn.meta;
    let s = &misn.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let stel = |v: i32| ranged(&space.spob, ns, v, 128, 2175);
    let sys = |v: i32| ranged(&space.syst, ns, v, 128, 2175);
    let dude = |v: i32| ranged(&space.dude, ns, v, 128, i32::MAX);
    let offer = 4000 + (m.id as i64 - 128);
    let dt = |id: i32| desc_text(space, ns, id as i64);
    let dg = |id: i32| desc_graphic(space, ns, id as i64);
    let f = s.flags;
    let f2 = s.flags2;
    let fl = Obj::new()
        .with("autoAbort", f & 0x0001 != 0)
        .with("hideDestArrows", f & 0x0002 != 0)
        .with("cantRefuse", f & 0x0004 != 0)
        .with("remove100FuelOnAutoAbort", f & 0x0008 != 0)
        .with("infiniteAuxShips", f & 0x0010 != 0)
        .with("failIfScanned", f & 0x0020 != 0)
        .with("lose5xCompRewardOnAbort", f & 0x0040 != 0)
        .with("jettisonPenalty", f & 0x0080 != 0)
        .with("showGreenArrowInBriefing", f & 0x0100 != 0)
        .with("showArrowForShipSyst", f & 0x0200 != 0)
        .with("invisible", f & 0x0400 != 0)
        .with("freezeShipTypesAtStart", f & 0x0800 != 0)
        .with("notForCargoShips", f & 0x2000 != 0)
        .with("notForWarships", f & 0x4000 != 0)
        .with("failIfBoardedByPirates", f & 0x8000 != 0)
        .with("notOfferedIfInsufficientCargoSpace", f2 & 0x0001 != 0)
        .with("applyPayOnAutoAbort", f2 & 0x0002 != 0)
        .with("failIfPlayerDisabledOrDestroyed", f2 & 0x0004 != 0);
    let require = flags.resolve(ns, s.require)?.to_dec();
    let mut o = base;
    o.set("availStel", s.avail_stel)
        .set("availStelId", stel(s.avail_stel))
        .set("availLoc", s.avail_loc)
        .set("availRecord", s.avail_record)
        .set("availRating", s.avail_rating)
        .set("availRandom", s.avail_random)
        .set("availBits", &s.avail_bits)
        .set("availShipType", s.avail_ship_type)
        .set("require", require)
        .set("travelStel", s.travel_stel)
        .set("travelStelId", stel(s.travel_stel))
        .set("returnStel", s.return_stel)
        .set("returnStelId", stel(s.return_stel))
        .set("cargoType", s.cargo_type)
        .set("cargoQty", s.cargo_qty)
        .set("pickupMode", s.pickup_mode)
        .set("dropOffMode", s.dropoff_mode)
        .set("scanMask", s.scan_mask)
        .set("payVal", s.pay_val)
        .set("compGovt", s.comp_govt)
        .set("compReward", s.comp_reward)
        .set("timeLimit", s.time_limit)
        .set("canAbort", s.can_abort != 0)
        .set("datePostInc", s.date_post_inc)
        .set("dispWeight", s.disp_weight)
        .set("shipCount", s.ship_count)
        .set("shipSyst", s.ship_syst)
        .set("shipSystId", sys(s.ship_syst))
        .set("shipDude", s.ship_dude)
        .set("shipDudeId", dude(s.ship_dude))
        .set("shipGoal", s.ship_goal)
        .set("shipBehav", s.ship_behav)
        .set("shipStart", s.ship_start)
        .set("shipNames", str_list(space, ns, s.ship_name_id))
        .set("shipSubtitles", str_list(space, ns, s.ship_subtitle))
        .set("auxShipCount", s.aux_ship_count)
        .set("auxShipDude", s.aux_ship_dude)
        .set("auxShipDudeId", dude(s.aux_ship_dude))
        .set("auxShipSyst", s.aux_ship_syst)
        .set("auxShipSystId", sys(s.aux_ship_syst))
        .set("flags", fl)
        .set("onAccept", &s.on_accept)
        .set("onRefuse", &s.on_refuse)
        .set("onSuccess", &s.on_success)
        .set("onFailure", &s.on_failure)
        .set("onAbort", &s.on_abort)
        .set("onShipDone", &s.on_ship_done)
        .set("offerText", desc_text(space, ns, offer))
        .set("briefText", dt(s.brief_text))
        .set("quickBrief", dt(s.quick_brief))
        .set("loadCargoText", dt(s.load_carg_text))
        .set("dropOffCargoText", dt(s.drop_carg_text))
        .set("completionText", dt(s.comp_text))
        .set("failText", dt(s.fail_text))
        .set("refuseText", dt(s.refuse_text))
        .set("shipDoneText", dt(s.ship_done_text))
        .set("acceptButton", &s.accept_button)
        .set("refuseButton", &s.refuse_button)
        .set("offerPict", desc_graphic(space, ns, offer))
        .set("briefPict", dg(s.brief_text))
        .set("quickBriefPict", dg(s.quick_brief))
        .set("loadCargoPict", dg(s.load_carg_text))
        .set("dropOffCargoPict", dg(s.drop_carg_text))
        .set("completionPict", dg(s.comp_text))
        .set("failPict", dg(s.fail_text))
        .set("refusePict", dg(s.refuse_text))
        .set("shipDonePict", dg(s.ship_done_text));
    Ok(o)
}

// ---------------------------------------------------------------- përs

fn pers_link_syst(v: i32, space: &Space, ns: &str, id: &str) -> Json {
    if let Some(j) = link_syst_common(v, space, ns, "përs", id) {
        return j;
    }
    if v == 9999 {
        return Obj::new().with("type", "independentSystems").into();
    }
    if let Some(j) = link_syst_govt(v, space, ns, "përs", id) {
        return j;
    }
    if v == -1 {
        return Obj::new().with("type", "any").into();
    }
    not_found(&format!("përs {} has LinkSyst {}, which is in no range; it appears in no system", id, v));
    Obj::new().with("type", "none").into()
}

fn quote(space: &Space, ns: &str, strn_id: i64, index: i32) -> String {
    if index < 1 {
        return String::new();
    }
    strn(space, ns, strn_id).and_then(|v| at(v, index as i64 - 1)).cloned().unwrap_or_default()
}

pub fn pers_parse(pers: &Res<PersRes>, space: &Space) -> Record {
    let m = &pers.meta;
    let p = &pers.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = &m.global_id;
    let ship = space
        .ship
        .local(ns, p.ship_type as i64)
        .ok_or_else(|| format!("Missing shïp id {} for përs {}", p.ship_type, id))?;
    let mut weapons = Vec::new();
    for &(wid, count, ammo) in &p.weapons {
        match space.weap.local(ns, wid as i64) {
            Some(w) => {
                weapons.push(Obj::new().with("id", &w.meta.global_id).with("count", count).with("ammo", ammo).into())
            }
            None => not_found(&format!("Missing wëap id {} for përs {}", wid, id)),
        }
    }
    let mut govt: Option<String> = None;
    if p.govt >= 128 {
        govt = gid(&space.govt, ns, p.govt as i64);
        if govt.is_none() {
            not_found(&format!("Missing gövt id {} for përs {}", p.govt, id));
        }
    }
    let mut link_mission: Option<String> = None;
    if p.link_mission >= 128 {
        link_mission = gid(&space.misn, ns, p.link_mission as i64);
        if link_mission.is_none() {
            not_found(&format!("Missing mïsn id {} for përs {}", p.link_mission, id));
        }
    }
    let hail_pict: Option<String> = if p.hail_pict >= 128 { gid(&space.pict, ns, p.hail_pict as i64) } else { None };
    let f = p.flags;
    let fl = Obj::new()
        .with("keepsGrudge", f & 0x0001 != 0)
        .with("usesEscapePodAndAfterburner", f & 0x0002 != 0)
        .with("hailOnlyWithGrudge", f & 0x0004 != 0)
        .with("hailOnlyWhenLikesPlayer", f & 0x0008 != 0)
        .with("hailOnlyWhenAttacking", f & 0x0010 != 0)
        .with("hailOnlyWhenDisabled", f & 0x0020 != 0)
        .with("replaceWithSpecialShip", f & 0x0040 != 0)
        .with("hailOnlyOnce", f & 0x0080 != 0)
        .with("deactivateAfterMission", f & 0x0100 != 0)
        .with("offerMissionOnBoarding", f & 0x0200 != 0)
        .with("hailOnlyWhenMissionAvailable", f & 0x0400 != 0)
        .with("leavesAfterMissionAccepted", f & 0x0800 != 0)
        .with("noMissionIfWimpyTrader", f & 0x1000 != 0)
        .with("noMissionIfBeefyTrader", f & 0x2000 != 0)
        .with("noMissionIfWarship", f & 0x4000 != 0)
        .with("showDisasterInfoWhenHailing", f & 0x8000 != 0);
    let mut o = base;
    o.set("linkSyst", pers_link_syst(p.link_system, space, ns, id))
        .set("govt", govt)
        .set("aiType", p.ai_type)
        .set("aggression", p.aggression)
        .set("cowardice", p.cowardice)
        .set("ship", &ship.meta.global_id)
        .set("weapons", Json::Arr(weapons))
        .set("credits", p.credits)
        .set("shieldMod", p.shield_mod)
        .set("hailPict", hail_pict)
        .set("commQuote", quote(space, ns, 7100, p.comm_quote))
        .set("hailQuote", quote(space, ns, 7101, p.hail_quote))
        .set("linkMission", link_mission)
        .set("flags", fl)
        .set("activeOn", &p.active_on)
        .set("grantClass", p.grant_class)
        .set("grantCount", p.grant_count)
        .set("grantChance", p.grant_chance)
        .set("subtitle", &p.subtitle)
        .set("color", p.color)
        .set("startsWithNoFuel", p.flags2 & 0x0001 != 0);
    Ok(o)
}

// ---------------------------------------------------------------- crön

fn news_strings(space: &Space, ns: &str, str_id: i32) -> Vec<String> {
    if str_id <= 0 {
        return Vec::new();
    }
    strn(space, ns, str_id as i64)
        .map(|v| v.iter().filter(|s| !js_trim(s).is_empty()).cloned().collect())
        .unwrap_or_default()
}

pub fn cron_parse(cron: &Res<CronRes>, space: &Space, flags: &FlagMap) -> Record {
    let m = &cron.meta;
    let c = &cron.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let contribute = flags.resolve(ns, c.contribute)?.to_dec();
    let require = flags.resolve(ns, c.require)?.to_dec();
    let mut govt_news = Vec::new();
    for &(g, news) in &c.govt_news {
        let Some(gr) = space.govt.local(ns, g as i64) else {
            not_found(&format!("No gövt {} for crön {} news", g, m.global_id));
            continue;
        };
        let strings = news_strings(space, ns, news);
        if !strings.is_empty() {
            govt_news.push(Obj::new().with("govt", &gr.meta.global_id).with("strings", strs(&strings)).into());
        }
    }
    let mut o = base;
    o.set("firstDay", c.first_day)
        .set("firstMonth", c.first_month)
        .set("firstYear", c.first_year)
        .set("lastDay", c.last_day)
        .set("lastMonth", c.last_month)
        .set("lastYear", c.last_year)
        .set("random", c.random)
        .set("duration", c.duration)
        .set("preHoldoff", c.pre_holdoff)
        .set("postHoldoff", c.post_holdoff)
        .set("loopOnStart", c.flags & 0x0001 != 0)
        .set("loopOnEnd", c.flags & 0x0002 != 0)
        .set("enableOn", &c.enable_on)
        .set("onStart", &c.on_start)
        .set("onEnd", &c.on_end)
        .set("contribute", contribute)
        .set("require", require)
        .set("indNews", strs(&news_strings(space, ns, c.ind_news_str)))
        .set("govtNews", Json::Arr(govt_news));
    Ok(o)
}

// ---------------------------------------------------------------- chär

const DEFAULT_COMMODITY_BASE_PRICES: [i64; 6] = [75, 350, 750, 900, 200, 550];

/// parseCommodityBasePrices
pub fn parse_commodity_base_prices(strings: Option<&Vec<String>>) -> Vec<f64> {
    DEFAULT_COMMODITY_BASE_PRICES
        .iter()
        .enumerate()
        .map(|(i, &fallback)| {
            let text = strings.and_then(|v| v.get(i)).map(|s| js_trim(s)).unwrap_or("");
            // /^\d+$/ then Number(text); Number.isSafeInteger && >= 1.
            if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) {
                let digits = text.trim_start_matches('0');
                if digits.len() <= 16 {
                    let v: u64 = if digits.is_empty() { 0 } else { digits.parse().unwrap() };
                    if v <= 9_007_199_254_740_991 && v >= 1 {
                        return v as f64;
                    }
                }
            }
            fallback as f64
        })
        .collect()
}

pub fn char_parse(chr: &Res<CharRes>, space: &Space) -> Record {
    let m = &chr.meta;
    let c = &chr.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let id = &m.global_id;
    let ship = match space.ship.local(ns, c.starting_ship as i64) {
        Some(s) => s.meta.global_id.clone(),
        None => {
            not_found(&format!("chär {} starting shïp {} not found", id, c.starting_ship));
            "default".to_string()
        }
    };
    let mut systems = Vec::new();
    for &s in &c.starting_systems {
        match space.syst.local(ns, s as i64) {
            Some(r) => systems.push(r.meta.global_id.clone()),
            None => not_found(&format!("chär {} starting sÿst {} not found", id, s)),
        }
    }
    if c.starting_systems.is_empty() {
        if let Some(r) = space.syst.local(ns, 128) {
            systems.push(r.meta.global_id.clone());
        }
    }
    let mut intro_picts = Vec::new();
    for &(p, delay) in &c.intro_picts {
        match space.pict.local(ns, p as i64) {
            Some(r) => intro_picts.push(Obj::new().with("pict", &r.meta.global_id).with("delay", delay).into()),
            None => not_found(&format!("chär {} intro PICT {} not found", id, p)),
        }
    }
    let intro_desc = if c.intro_text >= 0 { space.desc.local(ns, c.intro_text as i64) } else { None };
    let intro_graphic = match intro_desc {
        Some(d) if d.r.graphic > 0 => gid(&space.pict, ns, d.r.graphic as i64),
        _ => None,
    };
    let mut govt_statuses = Vec::new();
    for &(g, status) in &c.govt_statuses {
        if let Some(r) = space.govt.local(ns, g as i64) {
            govt_statuses.push(Obj::new().with("govt", &r.meta.global_id).with("status", status).into());
        }
    }
    let list = |sid: i64| strs(strn(space, ns, sid).map(|v| v.as_slice()).unwrap_or(&[]));
    let prices = parse_commodity_base_prices(strn(space, ns, 4004));
    let mut o = base;
    o.set("cargoNames", list(4000))
        .set("cargoNamesLower", list(4001))
        .set("cargoAbbrevs", list(4002))
        .set("commodityBasePrices", Json::Arr(prices.into_iter().map(Json::Num).collect()))
        .set("credits", c.starting_credits)
        .set("ship", ship)
        .set("systems", strs(&systems))
        .set(
            "date",
            Obj::new().with("day", c.starting_day).with("month", c.starting_month).with("year", c.starting_year),
        )
        .set("datePrefix", &c.date_prefix)
        .set("dateSuffix", &c.date_suffix)
        .set("onStart", &c.on_start)
        .set("introText", intro_desc.map(|d| d.r.text.clone()).unwrap_or_default())
        .set("introTextPict", intro_graphic)
        .set("introMovie", intro_desc.map(|d| d.r.movie_file.clone()).unwrap_or_default())
        .set("introPicts", Json::Arr(intro_picts))
        .set("combatRating", c.combat_rating)
        .set("isDefault", c.is_default)
        .set("govtStatuses", Json::Arr(govt_statuses));
    Ok(o)
}

// ---------------------------------------------------------------- ränk

pub fn rank_parse(rank: &Res<RankRes>, space: &Space, flags: &FlagMap) -> Record {
    let m = &rank.meta;
    let r = &rank.r;
    let ns = m.writer_prefix.as_str();
    let base = base_parse(m);
    let mut affil: Option<String> = None;
    if r.affil_govt >= 0 {
        affil = gid(&space.govt, ns, r.affil_govt as i64);
        if affil.is_none() {
            not_found(&format!("No gövt {} for ränk {}", r.affil_govt, m.global_id));
        }
    }
    let f = r.flags;
    let rf = Obj::new()
        .with("dropOtherRanksWhenActivated", f & 0x0001 != 0)
        .with("dropOtherRanksWhenDeactivated", f & 0x0002 != 0)
        .with("dropIfDestroyGovtOrAllyShip", f & 0x0004 != 0)
        .with("permanent", f & 0x0008 != 0)
        .with("dropLowerRanksWhenActivated", f & 0x0010 != 0)
        .with("dropLowerRanksWhenDeactivated", f & 0x0020 != 0)
        .with("dropIfCrimeAgainstGovt", f & 0x0040 != 0)
        .with("govtShipsWontAttack", f & 0x0100 != 0)
        .with("canAlwaysLandOnGovtStellars", f & 0x0200 != 0)
        .with("canRequestBattleAssistance", f & 0x0400 != 0)
        .with("freeRefuelAndRepair", f & 0x0800 != 0);
    let contribute = flags.resolve(ns, r.contribute)?.to_dec();
    let mut o = base;
    o.set("weight", r.weight)
        .set("affilGovt", affil)
        .set("contribute", contribute)
        .set("salary", r.salary)
        .set("salaryCap", r.salary_cap)
        .set("priceMod", r.price_mod)
        .set("flags", r.flags)
        .set("rankFlags", rf)
        .set("convName", &r.conv_name)
        .set("shortName", &r.conv_short_name);
    Ok(o)
}

#[allow(dead_code)]
fn _meta_unused(_: &Meta) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defense_count() {
        assert_eq!(decode_defense_count(0), None);
        assert_eq!(decode_defense_count(5), Some((5, None)));
        assert_eq!(decode_defense_count(1000), None);
        assert_eq!(decode_defense_count(1153), Some((15, Some(3))));
        assert_eq!(decode_defense_count(1200), Some((20, None)));
        assert_eq!(decode_defense_count(12004), Some((200, Some(4))));
    }

    #[test]
    fn commodity_prices() {
        let v = vec!["10".to_string(), " 0 ".into(), "1,000".into(), "007".into(), "99999999999999999".into()];
        assert_eq!(parse_commodity_base_prices(Some(&v)), vec![10.0, 350.0, 750.0, 7.0, 200.0, 550.0]);
        assert_eq!(parse_commodity_base_prices(None), vec![75.0, 350.0, 750.0, 900.0, 200.0, 550.0]);
    }

    #[test]
    fn debris_spin() {
        assert_eq!(debris_spin_for(128), 501);
        assert_eq!(debris_spin_for(135), 502);
        assert_eq!(debris_spin_for(143), 504);
        assert_eq!(debris_spin_for(200), 504);
        assert_eq!(debris_spin_for(100), 501);
    }
}
