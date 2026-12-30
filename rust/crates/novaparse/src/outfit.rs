//! Port of parsers/outfit_parse.ts and built_in_weapon_outfit.ts.

use crate::flags::FlagMap;
use crate::json::{Json, Obj};
use crate::resources::{FnVal, OutfRes};
use crate::space::{Res, Space};
use crate::weapon::{default_base, ship_turn_rate_conversion_factor};
use crate::{base_parse, not_found, FPS};

pub const SHIP_SPEED_CONVERSION_FACTOR: f64 = 1.5 * FPS / 100.0;
pub const SHIP_ACCELERATION_CONVERSION_FACTOR: f64 = FPS * FPS / 5000.0;
pub const DEIONIZE_FRAME_RATE: f64 = FPS;

pub fn outfit_turn_rate_conversion_factor() -> f64 {
    ship_turn_rate_conversion_factor() / 10.0
}

/// decodeCloakModVal
fn decode_cloak(m: i32) -> Obj {
    let b = |bit: i32| m & bit != 0;
    let n = |bit: i32, v: i32| if b(bit) { v } else { 0 };
    Obj::new()
        .with("isCloak", true)
        .with("fasterFading", b(0x1))
        .with("hidesFromRadar", !b(0x2))
        .with("dropsShieldsOnActivate", b(0x4))
        .with("deactivatesWhenHit", b(0x8))
        .with("fuelPerSecond", n(0x10, 1) + n(0x20, 2) + n(0x40, 4) + n(0x80, 8))
        .with("shieldPerSecond", n(0x100, 1) + n(0x200, 2) + n(0x400, 4) + n(0x800, 8))
        .with("areaCloak", b(0x1000))
        .with("rawModVal", m)
}

fn default_cloak() -> Obj {
    Obj::new()
        .with("isCloak", false)
        .with("fasterFading", false)
        .with("hidesFromRadar", false)
        .with("dropsShieldsOnActivate", false)
        .with("deactivatesWhenHit", false)
        .with("fuelPerSecond", 0)
        .with("shieldPerSecond", 0)
        .with("areaCloak", false)
        .with("rawModVal", 0)
}

fn decode_cloak_scanner(m: i32) -> Obj {
    Obj::new()
        .with("isCloakScanner", true)
        .with("revealsOnRadar", m & 0x1 != 0)
        .with("revealsOnScreen", m & 0x2 != 0)
        .with("targetsUntargetable", m & 0x4 != 0)
        .with("targetsCloaked", m & 0x8 != 0)
        .with("rawModVal", m)
}

fn default_cloak_scanner() -> Obj {
    Obj::new()
        .with("isCloakScanner", false)
        .with("revealsOnRadar", false)
        .with("revealsOnScreen", false)
        .with("targetsUntargetable", false)
        .with("targetsCloaked", false)
        .with("rawModVal", 0)
}

/// decodeRequireGovt
pub fn decode_require_govt(raw: i32) -> (Option<i32>, &'static str) {
    for (offset, scope) in
        [(0, "govtOrAllies"), (1000, "independentOrGovt"), (2000, "exceptGovt"), (3000, "exceptIndependentOrGovt")]
    {
        if raw >= offset + 128 && raw <= offset + 383 {
            return (Some(raw - offset), scope);
        }
    }
    (None, "all")
}

fn num(v: FnVal) -> i32 {
    match v {
        FnVal::Num(n) => n,
        // Unreachable: every numeric ModType carries a number (outf_resource.ts).
        FnVal::Bool(_) => panic!("outfit function value has the wrong type"),
    }
}

/// OutfitParse
pub fn outfit_parse(o: &Res<OutfRes>, space: &Space, flags: &FlagMap) -> Result<Obj, String> {
    let outf = &o.r;
    let ns = o.meta.writer_prefix.as_str();
    let id = o.meta.global_id.as_str();
    let mut weapons = Obj::new();
    let mut physics = Obj::new().with("freeMass", outf.mass);
    let mut ammo_for: Json = Json::Null;
    let mut increases_max: Json = Json::Null;
    let mut mining_scoop = false;
    let mut murk_clear: f64 = 0.0;
    let mut interference_reduction: f64 = 0.0;
    let mut iff = false;
    let mut auto_refuel = false;
    let mut multi_jump: f64 = 0.0;
    let mut density_scanner = false;
    let mut map: Json = Json::Null;
    let mut marines: f64 = 0.0;
    let mut repair_system = false;
    let mut escape_pod = false;
    let mut auto_eject = false;
    let mut clean_legal_record: Json = Json::Null;
    let mut iff_scrambler_class: Json = Json::Null;
    let mut reinforcement_inhibitor_class: Json = Json::Null;
    let mut paint_color: Json = Json::Null;
    let mut bomb: Json = Json::Null;
    let mut nonlethal_bomb: Json = Json::Null;
    let mut jamming = [0f64; 4];
    let mut cloak = default_cloak();
    let mut cloak_scanner = default_cloak_scanner();

    let phys_num = |physics: &Obj, k: &str| -> f64 {
        match physics.get(k) {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        }
    };

    for &(ftype, fval) in &outf.functions {
        match ftype {
            "cloak" => cloak = decode_cloak(num(fval)),
            "cloak scanner" => cloak_scanner = decode_cloak_scanner(num(fval)),
            "weapon" => {
                let v = num(fval);
                match space.weap.local(ns, v as i64) {
                    None => not_found(&format!("Missing wëap id {} for oütf {}", v, id)),
                    Some(w) => {
                        let g = &w.meta.global_id;
                        let cur = match weapons.get(g) {
                            Some(Json::Num(n)) => *n,
                            _ => 0.0,
                        };
                        weapons.set(g, cur + 1.0);
                    }
                }
            }
            "ammunition" => {
                let v = num(fval);
                match space.weap.local(ns, v as i64) {
                    None => not_found(&format!("Missing wëap id {} for ammunition oütf {}", v, id)),
                    Some(w) => ammo_for = (&w.meta.global_id).into(),
                }
            }
            "increase maximum" => {
                let v = num(fval);
                match space.outf.local(ns, v as i64) {
                    None => not_found(&format!("Missing oütf id {} for increase-maximum oütf {}", v, id)),
                    Some(m) => increases_max = (&m.meta.global_id).into(),
                }
            }
            "afterburner" => {
                physics.set("afterburner", num(fval));
            }
            "mining scoop" => mining_scoop = true,
            "freeCargo" | "shield" | "armor" | "energy" | "ionization" | "maxGuns" | "maxTurrets" => {
                physics.set(ftype, num(fval));
            }
            "shieldRecharge" | "armorRecharge" => {
                physics.set(ftype, num(fval) as f64 * FPS / 1000.0);
            }
            "deionize" => {
                physics.set("deionize", num(fval) as f64 * DEIONIZE_FRAME_RATE / 100.0);
            }
            "turnRate" => {
                physics.set("turnRate", num(fval) as f64 * outfit_turn_rate_conversion_factor());
            }
            "energyRecharge" => {
                let v = num(fval);
                physics.set("energyRecharge", if v == 0 { 0.0 } else { FPS / v as f64 });
            }
            "speed" => {
                physics.set("speed", num(fval) as f64 * SHIP_SPEED_CONVERSION_FACTOR);
            }
            "acceleration" => {
                physics.set("acceleration", num(fval) as f64 * SHIP_ACCELERATION_CONVERSION_FACTOR);
            }
            "hyperspace dist mod" => {
                physics.set("jumpDistanceMod", num(fval));
            }
            "fast jump" => {
                physics.set("canJumpWithoutSlowing", true);
            }
            "inertial damper" => {
                physics.set("inertialess", true);
            }
            "gravity resistance" => {
                physics.set("ignoresGravity", true);
            }
            "murk modifier" => murk_clear -= num(fval) as f64,
            "interference mod" => interference_reduction += num(fval) as f64,
            "IFF" => iff = true,
            "auto refuel" => {
                auto_refuel = true;
                physics.set("autoRefuel", true);
            }
            "multi-jump" => {
                let v = num(fval) as f64;
                multi_jump += v;
                let cur = phys_num(&physics, "multiJump");
                physics.set("multiJump", cur + v);
            }
            "hyperspace speed mod" => {
                let v = num(fval) as f64;
                let cur = phys_num(&physics, "hyperspaceSpeedMod");
                physics.set("hyperspaceSpeedMod", cur + v);
            }
            "density scanner" => density_scanner = true,
            "map" => map = num(fval).into(),
            "marines" => marines += num(fval) as f64,
            "repair system" => repair_system = true,
            "escape pod" => escape_pod = true,
            "auto eject" => auto_eject = true,
            "clean legal record" => clean_legal_record = num(fval).into(),
            "iff scrambler" => iff_scrambler_class = num(fval).into(),
            "reinforcement inhibitor" => reinforcement_inhibitor_class = num(fval).into(),
            "paint" => paint_color = num(fval).into(),
            "bomb" => {
                let v = num(fval);
                let desc = if v < 0 { None } else { space.desc.local(ns, v as i64) };
                if v >= 0 && desc.is_none() {
                    not_found(&format!("Missing dësc id {} for bomb oütf {}", v, id));
                }
                bomb = Obj::new().with("desc", desc.map(|d| d.meta.global_id.clone())).into();
            }
            "nonlethal bomb" => {
                let v = num(fval);
                let boom = space.boom.local(ns, v as i64);
                if boom.is_none() {
                    not_found(&format!("Missing bööm id {} for nonlethal bomb oütf {}", v, id));
                }
                nonlethal_bomb = Obj::new().with("explosion", boom.map(|b| b.meta.global_id.clone())).into();
            }
            "jam 1" | "jam 2" | "jam 3" | "jam 4" => {
                let idx = (ftype.as_bytes()[4] - b'1') as usize;
                jamming[idx] += num(fval) as f64;
            }
            _ => {}
        }
    }

    let pict = match space.pict.local(ns, outf.pict_id as i64) {
        Some(p) => p.meta.global_id.clone(),
        None => {
            not_found(&format!("No matching PICT for oütf of id {}", id));
            "default".to_string()
        }
    };
    let desc = match space.desc.local(ns, outf.desc_id as i64) {
        Some(d) => d.r.text.clone(),
        None => {
            not_found(&format!("No matching dësc for oütf of id {}", id));
            String::new()
        }
    };
    let (govt_local, scope) = decode_require_govt(outf.require_bits_apply_to);
    let require_govt: Option<String> =
        govt_local.and_then(|g| space.govt.local(ns, g as i64)).map(|g| g.meta.global_id.clone());
    let f = outf.flags;
    let contribute = format!("0x{}", flags.resolve(ns, outf.contribute)?.to_hex());
    let require = format!("0x{}", flags.resolve(ns, outf.require)?.to_hex());
    let mut out = base_parse(&o.meta);
    out.set("weapons", weapons)
        .set("physics", physics)
        .set("jamming", Json::Arr(jamming.iter().map(|&v| v.into()).collect()))
        .set("cloak", cloak)
        .set("cloakScanner", cloak_scanner)
        .set("pict", pict)
        .set("price", outf.cost)
        .set("desc", desc)
        .set("displayWeight", outf.display_weight)
        .set("techLevel", outf.tech_level)
        .set("max", outf.max)
        .set("buyRandom", outf.available_random)
        .set("availability", &outf.availability)
        .set("onPurchase", &outf.on_purchase)
        .set("onSell", &outf.on_sell)
        .set("contribute", contribute)
        .set("require", require)
        .set("fixedGun", f & 0x1 > 0)
        .set("turret", f & 0x2 > 0)
        .set("persistent", f & 0x4 > 0)
        .set("cantSell", f & 0x8 > 0)
        .set("removeAfterPurchase", f & 0x10 > 0)
        .set("persistentOnShipChange", f & 0x20 > 0)
        .set("showAsRank", f & 0x2000 > 0)
        .set("priceScalesWithShipMass", f & 0x200 > 0)
        .set("massScalesWithShipMass", f & 0x400 > 0)
        .set("requireGovtScope", if require_govt.is_none() { "all" } else { scope })
        .set("requireGovt", require_govt)
        .set("builtIn", false)
        .set("hideUnlessRequirementsMet", f & 0x100 > 0)
        .set("sellAnywhere", f & 0x800 > 0)
        .set("excludesEqualDisplayWeight", f & 0x1000 > 0)
        .set("hideUnlessAvailable", f & 0x4000 > 0)
        .set("ammoFor", ammo_for)
        .set("increasesMax", increases_max)
        .set("miningScoop", mining_scoop)
        .set("scanMask", outf.scan_mask)
        .set("itemClass", outf.item_class)
        .set("lcName", &outf.lc_name)
        .set("lcPlural", &outf.lc_plural)
        .set("shortName", &outf.outfitter_name)
        .set("murkClear", murk_clear)
        .set("interferenceReduction", interference_reduction)
        .set("iff", iff)
        .set("autoRefuel", auto_refuel)
        .set("multiJump", multi_jump)
        .set("densityScanner", density_scanner)
        .set("map", map)
        .set("marines", marines)
        .set("repairSystem", repair_system)
        .set("escapePod", escape_pod)
        .set("autoEject", auto_eject)
        .set("cleanLegalRecord", clean_legal_record)
        .set("iffScramblerClass", iff_scrambler_class)
        .set("reinforcementInhibitorClass", reinforcement_inhibitor_class)
        .set("paintColor", paint_color)
        .set("bomb", bomb)
        .set("nonlethalBomb", nonlethal_bomb);
    Ok(out)
}

pub const BUILT_IN_WEAPON_OUTFIT_SUFFIX: &str = ":builtInWeapon";
pub const BUILT_IN_AMMO_OUTFIT_SUFFIX: &str = ":builtInAmmo";

pub fn built_in_weapon_outfit_id(w: &str) -> String {
    format!("{}{}", w, BUILT_IN_WEAPON_OUTFIT_SUFFIX)
}
pub fn built_in_ammo_outfit_id(w: &str) -> String {
    format!("{}{}", w, BUILT_IN_AMMO_OUTFIT_SUFFIX)
}

/// builtInOutfitWeaponId: (is_weapon, weapon id)
pub fn built_in_outfit_weapon_id(outfit_id: &str) -> Option<(bool, String)> {
    if let Some(w) = outfit_id.strip_suffix(BUILT_IN_WEAPON_OUTFIT_SUFFIX) {
        return Some((true, w.to_string()));
    }
    outfit_id.strip_suffix(BUILT_IN_AMMO_OUTFIT_SUFFIX).map(|w| (false, w.to_string()))
}

/// preferredAmmoOutfit
pub fn preferred_ammo_outfit(feeding: &[String]) -> Option<String> {
    let rank = |id: &str| -> (i32, f64) {
        let colon = id.rfind(':');
        let (ns, num) = match colon {
            Some(c) => (&id[..c], &id[c + 1..]),
            None => ("", id),
        };
        let n = js_number(num);
        (if ns == "nova" && colon.is_some() { 0 } else { 1 }, if n.is_finite() { n } else { f64::INFINITY })
    };
    let mut best: Option<String> = None;
    let mut best_rank: Option<(i32, f64)> = None;
    for id in feeding {
        let r = rank(id);
        let better = match best_rank {
            None => true,
            Some(b) => r.0 < b.0 || (r.0 == b.0 && r.1 < b.1),
        };
        if better {
            best = Some(id.clone());
            best_rank = Some(r);
        }
    }
    best
}

/// JS Number(s) for the strings this can meet (decimal integers, "").
fn js_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    t.parse::<f64>().ok().filter(|_| t.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'+' || b == b'.')).unwrap_or(f64::NAN)
}

/// getDefaultOutfitData
fn default_outfit() -> Obj {
    let mut o = default_base();
    o.set("weapons", Obj::new())
        .set("physics", Obj::new().with("freeMass", 0))
        .set("jamming", Json::Arr(vec![0.into(), 0.into(), 0.into(), 0.into()]))
        .set("cloak", default_cloak())
        .set("cloakScanner", default_cloak_scanner())
        .set("pict", "default")
        .set("price", 0)
        .set("desc", "default outfit")
        .set("displayWeight", 0)
        .set("techLevel", 0)
        .set("hideUnlessRequirementsMet", false)
        .set("sellAnywhere", false)
        .set("excludesEqualDisplayWeight", false)
        .set("hideUnlessAvailable", false)
        .set("max", 0)
        .set("buyRandom", 100)
        .set("availability", "")
        .set("onPurchase", "")
        .set("onSell", "")
        .set("contribute", "0x0")
        .set("require", "0x0")
        .set("fixedGun", false)
        .set("turret", false)
        .set("persistent", false)
        .set("cantSell", false)
        .set("removeAfterPurchase", false)
        .set("persistentOnShipChange", false)
        .set("showAsRank", false)
        .set("priceScalesWithShipMass", false)
        .set("massScalesWithShipMass", false)
        .set("requireGovt", Json::Null)
        .set("requireGovtScope", "all")
        .set("builtIn", false)
        .set("ammoFor", Json::Null)
        .set("increasesMax", Json::Null)
        .set("miningScoop", false)
        .set("scanMask", 0)
        .set("itemClass", 0)
        .set("lcName", "")
        .set("lcPlural", "")
        .set("shortName", "")
        .set("murkClear", 0)
        .set("interferenceReduction", 0)
        .set("iff", false)
        .set("autoRefuel", false)
        .set("multiJump", 0)
        .set("densityScanner", false)
        .set("map", Json::Null)
        .set("marines", 0)
        .set("repairSystem", false)
        .set("escapePod", false)
        .set("autoEject", false)
        .set("cleanLegalRecord", Json::Null)
        .set("iffScramblerClass", Json::Null)
        .set("reinforcementInhibitorClass", Json::Null)
        .set("paintColor", Json::Null)
        .set("bomb", Json::Null)
        .set("nonlethalBomb", Json::Null);
    o
}

fn s(o: &Obj, k: &str) -> String {
    match o.get(k) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    }
}

fn built_in_base(weapon: &Obj) -> Obj {
    let mut o = default_outfit();
    o.set("prefix", s(weapon, "prefix"))
        .set("physics", Obj::new().with("freeMass", 0))
        .set("price", 0)
        .set("cantSell", true)
        .set("builtIn", true);
    o
}

/// makeBuiltInWeaponOutfit
pub fn make_built_in_weapon_outfit(weapon: &Obj) -> Obj {
    let g = s(weapon, "guidance");
    let turret = matches!(g.as_str(), "turret" | "pointDefense" | "beamTurret" | "pointDefenseBeam");
    let wid = s(weapon, "id");
    let name = s(weapon, "name");
    let mut o = built_in_base(weapon);
    o.set("id", built_in_weapon_outfit_id(&wid))
        .set("name", name.clone())
        .set("desc", name)
        .set("weapons", Obj::new().with(&wid, 1))
        .set("fixedGun", !turret)
        .set("turret", turret);
    o
}

/// ammoSupplyWeaponId
pub fn ammo_supply_weapon_id(weapon: &Obj) -> Option<String> {
    match weapon.get("ammoType") {
        Some(Json::Arr(a)) if a.first() == Some(&Json::Str("weapon".into())) => match a.get(1) {
            Some(Json::Str(s)) => Some(s.clone()),
            _ => None,
        },
        _ => None,
    }
}

/// makeBuiltInAmmoOutfit
pub fn make_built_in_ammo_outfit(weapon: &Obj) -> Obj {
    let wid = s(weapon, "id");
    let name = format!("{} Ammunition", s(weapon, "name"));
    let mut o = built_in_base(weapon);
    o.set("id", built_in_ammo_outfit_id(&wid))
        .set("name", name.clone())
        .set("desc", name)
        .set("ammoFor", ammo_supply_weapon_id(weapon).unwrap_or(wid));
    o
}
