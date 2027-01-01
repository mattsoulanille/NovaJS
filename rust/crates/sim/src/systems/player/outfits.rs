//! A ship whose outfits change while it flies: ship/outfit_edits.ts
//! `outfitsEdited`, and what an OutfitsState set anew has its providers
//! work out again (ship/outfit_plugin.ts `deriveWeaponsState`,
//! combat/jamming_plugin.ts `deriveJamming`, the capabilities, ShipPhysics).
//!
//! Setting a component emits its change event, so the providers run once the
//! events ahead of it are handled (`Event::OutfitsChanged`), and the empty
//! WeaponsComponent a new WeaponsState gets later still
//! (`Event::WeaponsChanged`).

use crate::components::*;
use crate::data::{AmmoType, Data, GuidanceKind, WeaponInfo, WeaponReach, WeaponType};
use crate::digest::WeaponStateStatic;
use crate::events::Event;
use crate::groups::ShipStatus;
use crate::systems::derive::*;
use crate::systems::{npc::NPC_UNBOUNDED_FIRE_RANGE, ship, weapons::js_str_cmp};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// oütf fields beyond `Data::outfit_ship`.
#[derive(Debug, Clone, Default)]
pub struct OutfitMore {
    /// `weapons`, in the data's order.
    pub weapons: Vec<(u16, f64)>,
    pub jamming: [f64; 4],
    pub marines: f64,
    pub max: f64,
    /// `ammoFor`, if that wëap is in the data.
    pub ammo_weapon: Option<u16>,
}

/// What `deriveWeaponsState` gives a wëap's state whatever the ship.
#[derive(Debug, Clone)]
pub struct WeaponMore {
    pub fire_group: FireGroup,
    pub max_ammo: f64,
    /// The outfits that supply its rounds, by id (a wëap of 'weapon' ammo).
    pub supply: Vec<u16>,
    /// `Data::weapon_state_statics` by which of `supply` the ship has (a bit
    /// each).
    pub statics: Vec<crate::reused::StaticNo>,
    /// The shïp of a bay's fighters.
    pub fighter: Option<u32>,
    /// Why nobody may mount it, beside what `scene::validate_weapon` finds.
    pub refused: Option<String>,
}

/// More outfits than this feeding one wëap are refused.
const MAX_SUPPLY: usize = 6;
/// How many sets of oütfs there are in a room's `Data::mixed`, of all its wëaps: each has a row. So many are made in well under a tick, and nothing
/// that is done to them takes longer.
const MAX_MIXED: usize = 2048;

/// `WeaponMore::supply` and `statics` of a wëap, with the rounds from `GameTables::made_from` on that somebody has brought.
#[derive(Debug, Clone)]
pub struct Mixed {
    weapon: u16,
    supply: Vec<u16>,
    pub(crate) statics: Vec<crate::reused::StaticNo>,
}

/// Somebody brings the oütf `id` into the room, or may: from now on a step finds what each wëap's state is with it, beside any others. (A step cannot
/// add a row, and a pilot who boards its ship takes its rounds.)
///
/// They stay until the room is gone, or with a record that is refused (`Data::forget_after`). Whether there is room for one more hangs on who was
/// here before, so one peer may refuse what another plays. Each that refuses goes on in TypeScript, which plays it, as the server does.
pub(crate) fn bring(data: &mut Data, id: u16) -> Result<(), String> {
    if !data.is_made(id) || data.mixed.iter().any(|m| m.supply.contains(&id)) {
        return Ok(());
    }
    let Some(from) = data.outfits[id as usize].ammo_for.clone() else { return Ok(()) };
    // (A bay's state names no rounds. One that is refused nobody mounts.)
    let fed: Vec<u16> = (0..data.weapon_mounts.len()).filter(|&w| data.weapons[w].kind != WeaponType::Bay && data.weapon_mounts[w].refused.is_none()
        && matches!(&data.weapons[w].ammo, AmmoType::Weapon(by) if *by == from)).map(|w| w as u16).collect();
    // (None is made before it is known that there is room for all.)
    let mut sets: usize = data.mixed.iter().map(|m| m.statics.len()).sum();
    for &weapon in &fed {
        let info = &data.weapon_mounts[weapon as usize];
        let (outfits, more) = match data.mixed.iter().find(|m| m.weapon == weapon) {
            Some(m) => (m.supply.len(), m.statics.len()),
            None => (info.supply.len(), 2 * info.statics.len()),
        };
        sets += more;
        if sets > MAX_MIXED {
            return Err(format!("unsupported: {} outfits feed wëap {}, among {} that weapons make of themselves", outfits + 1, data.weapons[weapon as usize].id,
                data.mixed.iter().flat_map(|m| &m.supply).chain([&id]).filter(|o| data.is_made(**o)).collect::<std::collections::BTreeSet<_>>().len()));
        }
    }
    for weapon in fed {
        let info = &data.weapon_mounts[weapon as usize];
        let at = data.mixed.iter().position(|m| m.weapon == weapon);
        let (mut supply, had) = at.map_or((info.supply.clone(), info.statics.clone()), |k| (data.mixed[k].supply.clone(), data.mixed[k].statics.clone()));
        let name = |o: u16| data.outfits[o as usize].id.as_str();
        let bit = supply.iter().take_while(|&&o| js_str_cmp(name(o), name(id)).is_lt()).count();
        supply.insert(bit, id);
        let base = data.weapon_state_statics[had[0]].clone();
        let statics = (0..1usize << supply.len()).map(|mask| {
            if mask >> bit & 1 == 0 {
                return had[mask & ((1 << bit) - 1) | mask >> (bit + 1) << bit]; // (Without it: as before.)
            }
            let st = with_supply(&base, &supply, mask, data);
            data.weapon_state_statics.number(st)
        }).collect();
        let it = Mixed { weapon, supply, statics };
        let mixed = std::sync::Arc::make_mut(&mut data.mixed);
        match at {
            Some(k) => mixed[k] = it,
            None => mixed.push(it),
        }
    }
    Ok(())
}

/// A wëap's state where those of `supply` are aboard that `mask` has.
fn with_supply(base: &WeaponStateStatic, supply: &[u16], mask: usize, data: &GameTables) -> WeaponStateStatic {
    let has: Vec<u16> = supply.iter().enumerate().filter(|(i, _)| mask >> i & 1 == 1).map(|(_, &o)| o).collect();
    WeaponStateStatic { ammo_outfits: Some(has.iter().map(|&o| data.outfits[o as usize].id.clone()).collect()), ammo: Some(has), ..base.clone() }
}

/// `WeaponMore::statics` of a ship with `aboard`.
#[inline]
pub(crate) fn static_of(weapon: u16, aboard: &[(u16, f64)], data: &GameTables, mixed: &[Mixed]) -> crate::reused::StaticNo {
    let info = &data.weapon_mounts[weapon as usize];
    let (supply, statics) = match mixed.iter().find(|m| m.weapon == weapon) {
        Some(m) => (&m.supply, &m.statics),
        None => (&info.supply, &info.statics),
    };
    statics[supply.iter().enumerate().fold(0, |m, (i, &o)| m | (aboard.iter().any(|s| s.0 == o) as usize) << i)]
}
const EFFECTIVE_REACH_MAX_DEPTH: usize = 4;
const ROCKET_APPROACH_RATE_PER_S: f64 = 2.7;

/// weapon_range.ts `projectileFlight` and `projectileEndSpeed`.
fn flight(w: &WeaponInfo, launch: f64) -> (f64, f64) {
    let duration_s = w.shot_duration / 1000.0;
    if w.guidance != GuidanceKind::Rocket {
        return (w.speed * duration_s, w.speed);
    }
    let k = ROCKET_APPROACH_RATE_PER_S;
    (w.speed * duration_s + (launch - w.speed) / k * (1.0 - m::exp(-k * duration_s)),
        w.speed + (launch - w.speed) * m::exp(-k * duration_s))
}

/// `weaponReach`.
fn reach(w: &WeaponInfo) -> f64 {
    match (w.kind, &w.beam) {
        (WeaponType::Bay, _) => f64::INFINITY,
        (_, Some(b)) => b.length,
        _ => flight(w, 0.0).0 + w.prox_radius,
    }
}

/// `weaponEffectiveReach`.
fn effective_reach(data: &GameTables, id: u16, seen: &mut Vec<u16>, launch: f64) -> f64 {
    let w = &data.weapons[id as usize];
    if w.kind != WeaponType::Projectile {
        return reach(w);
    }
    let (flight, end_speed) = flight(w, launch);
    let mut best = flight + w.prox_radius;
    if seen.len() >= EFFECTIVE_REACH_MAX_DEPTH {
        return best;
    }
    seen.push(id);
    for sub in &w.submunitions {
        if sub.count <= 0.0 || !sub.sub_if_expire || seen.contains(&sub.weapon) {
            continue;
        }
        let r = effective_reach(data, sub.weapon, seen, end_speed);
        if r.is_finite() {
            best = m::js_max(best, flight + r);
        }
    }
    seen.pop();
    best
}

/// npcWeaponReaches: max(reach ?? unbounded, subReach ?? 0).
pub(crate) fn npc_fire_reach(r: &WeaponReach) -> f64 {
    m::js_max(r.reach.unwrap_or(NPC_UNBOUNDED_FIRE_RANGE), r.sub_reach.unwrap_or(0.0))
}

/// What one oütf mounts of a wëap.
const MAX_MOUNTS: f64 = 64.0;

/// What every oütf and wëap gives whoever has it, of all of them.
pub(crate) fn load(b: &Value, data: &mut GameTables) -> Result<(), String> {
    let mut outfits = Vec::new();
    let mut support = vec![None; data.outfits.len()];
    for (k, o) in data.outfits.iter().enumerate() {
        let od = &data.game_data["Outfit"][&o.id];
        let mut weapons = Vec::new();
        if let Some(given) = od["weapons"].as_object() {
            // (The object's own order, which the parser drops.)
            let order: Vec<&str> = match b["weaponOrder"][&o.id].as_array() {
                Some(a) => a.iter().filter_map(|v| v.as_str()).collect(),
                None if given.len() < 2 => given.keys().map(|k| k.as_str()).collect(),
                None => return Err(format!("bundle has no `weaponOrder` for oütf {}", o.id)),
            };
            let mount = |id: &str| Ok::<_, String>(match data.named_weapon(&format!("oütf {}", o.id), id)? {
                Some(w) => Some((w, crate::intake::count(given.get(id).and_then(|v| v.as_f64()).ok_or("Outfit.weapons")?, MAX_MOUNTS,
                    "of a wëap from one oütf")?)),
                None => None,
            });
            for id in order {
                match mount(id) {
                    Ok(w) => weapons.extend(w),
                    Err(why) => { support[k].get_or_insert(why); }
                }
            }
        }
        outfits.push(OutfitMore {
            weapons,
            jamming: [0, 1, 2, 3].map(|i| od["jamming"][i].as_f64().unwrap_or(0.0)),
            marines: od["marines"].as_f64().unwrap_or(0.0),
            max: od["max"].as_f64().unwrap_or(0.0),
            ammo_weapon: o.ammo_for.as_deref().and_then(|w| data.weapon_index(w)),
        });
    }
    let mut weapons = Vec::new();
    for k in 0..data.weapons.len() {
        let w = &data.weapons[k];
        let wd = &data.game_data["Weapon"][&w.id];
        let own = reach(w);
        let sub = effective_reach(data, k as u16, &mut Vec::new(), 0.0);
        let turreted = matches!(w.guidance, GuidanceKind::Turret | GuidanceKind::BeamTurret | GuidanceKind::FrontQuadrant
            | GuidanceKind::RearQuadrant | GuidanceKind::PointDefense | GuidanceKind::PointDefenseBeam);
        let supplied = match &w.ammo {
            AmmoType::Weapon(by) if w.kind != WeaponType::Bay => Some(by.as_str()),
            _ => None,
        };
        let mut supply: Vec<u16> = (0..data.outfits.len() as u16)
            .filter(|&o| supplied.is_some() && data.outfits[o as usize].ammo_for.as_deref() == supplied).collect();
        supply.sort_by(|&a, &b| js_str_cmp(&data.outfits[a as usize].id, &data.outfits[b as usize].id));
        let refused = (supply.len() > MAX_SUPPLY).then(|| format!("unsupported: {} outfits feed wëap {}", supply.len(), w.id));
        supply.truncate(MAX_SUPPLY);
        let base = WeaponStateStatic {
            reach: own.is_finite().then_some(own),
            sub_reach: (sub.is_finite() && sub > own).then_some(sub),
            suicide_reach: w.destroy_ship_when_firing.then_some(own),
            turreted: turreted.then_some(true),
            ammo_outfits: None,
            ammo: None,
            missing: None,
            fire_group: None,
        };
        let fire_group = match wd["fireGroup"].as_str() {
            Some("primary") => FireGroup::Primary,
            Some("secondary") => FireGroup::Secondary,
            Some("pointDefense") => FireGroup::PointDefense,
            other => return Err(format!("wëap {}: fireGroup {:?}", w.id, other)),
        };
        let max_ammo = wd["maxAmmo"].as_f64().unwrap_or(0.0);
        let fighter = wd["shipID"].as_str().and_then(|s| data.ship_at(s))
            .filter(|_| w.kind == WeaponType::Bay).map(|s| s as u32);
        let fed = supplied.is_some();
        let statics = (0..1usize << supply.len()).map(|mask| {
            let st = if fed { with_supply(&base, &supply, mask, data) } else { base.clone() };
            data.weapon_state_statics.number(st)
        }).collect();
        weapons.push(WeaponMore { fire_group, max_ammo, supply, statics, fighter, refused });
    }
    data.outfit_mounts = outfits;
    data.outfit_support = support;
    data.weapon_mounts = weapons;
    Ok(())
}

/// outfit_edits.ts `outfitsEdited`: `changes` ([oütf, how many more]) were
/// made in place to ship `i`'s OutfitsState.
pub fn edited(w: &mut World, data: &Data, i: usize, changes: &[(u16, f64)], rounds: bool) {
    let c = &w.entities[i].c;
    let (hull, Some(h)) = (c.ship, c.parts) else { return };
    let (parts, spill) = w.ship_parts.split(h);
    let Some(o) = parts.outfits.as_ref().map(|o| o.of(&spill.counts)) else { return };
    for &(id, delta) in changes {
        let info = &data.outfit_ship[id as usize];
        let now = o.iter().find(|s| s.0 == id).map_or(0.0, |s| s.1);
        if (now > 0.0) != (now - delta > 0.0) && info.gives_capability
            || !rounds && (info.has_weapons || data.outfits[id as usize].ammo_for.is_some() || info.jams) {
            let uuid = w.entities[i].uuid;
            w.events.push(Event::OutfitsChanged { target: uuid });
            return;
        }
    }
    let ids: Vec<u16> = changes.iter().map(|c| c.0).collect();
    ship::refresh_ship_physics(&ids, hull, o, &mut parts.ship_physics, data);
}

/// Adds `count` of an oütf to a loadout (`Map.set` of the sum).
pub fn add(o: &mut Vec<(u16, f64)>, id: u16, count: f64) {
    if let Some(s) = o.iter_mut().find(|s| s.0 == id) {
        s.1 += count;
        return;
    }
    o.push((id, 0.0 + count));
}

pub fn count(o: &[(u16, f64)], id: u16) -> f64 {
    o.iter().find(|s| s.0 == id).map_or(0.0, |s| s.1)
}

/// `Map.delete`.
pub fn remove(o: &mut Vec<(u16, f64)>, id: u16) {
    if let Some(at) = o.iter().position(|s| s.0 == id) {
        o.remove(at);
    }
}

/// The providers' OutfitsState change handlers: ShipPhysics, Weapons,
/// Jamming, the capabilities.
pub fn outfits_changed(w: &mut World, data: &Data, target: Uuid) {
    let Some(i) = w.index_of(target) else { return };
    let c = &w.entities[i].c;
    let (hull, Some(h)) = (c.ship, c.parts) else { return };
    let (p, spill) = w.ship_parts.split(h);
    let Some(o) = p.outfits.as_ref().map(|o| o.of(&spill.counts).to_vec()) else { return };
    if let Some(s) = hull {
        p.ship_physics = Some(derive_ship_physics(&data.ship_state[s as usize].physics, &o, data));
    }
    let ws = derive_weapons_state(&o, data, &data.mixed);
    let state = p.weapons_state.get_or_insert(WeaponsState::EMPTY);
    // WeaponsComponent keeps its entries by wëap until it is emptied (`weapons_changed`): a step
    // before that runs on the old clocks, also of a wëap that has moved in the list.
    if let Some(local) = p.weapons_local.as_mut().filter(|l| l.len() > 0) {
        let (old, clocks) = (state.of(&spill.weapons), local.of(&spill.locals));
        let clocks: Vec<WeaponLocal> = ws.iter().map(|s| old.iter().position(|x| x.weapon == s.weapon).and_then(|k| clocks.get(k)).cloned()
            .unwrap_or(WeaponLocal { absent: true, ..Default::default() })).collect();
        local.set(&clocks, &mut spill.locals);
    }
    state.set(&ws, &mut spill.weapons);
    w.events.push(Event::WeaponsChanged { target });
    p.jamming = Some(derive_jamming(&o, hull, data));
    let caps = derive_capabilities(&o, data);
    let s = w.group_or_insert::<ShipStatus>(i);
    s.repair = Some(caps.repair);
    s.cloak = Some(caps.cloak);
    s.cloak_scanner = Some(caps.cloak_scanner);
    s.iff = Some(caps.iff);
    crate::flags::turn_on(w, data, i);
}

/// WeaponsComponentProvider's: every wëap's local state starts over.
pub fn weapons_changed(w: &mut World, target: Uuid) {
    let Some(i) = w.index_of(target) else { return };
    let Some(h) = w.entities[i].c.parts else { return };
    let (p, spill) = w.ship_parts.split(h);
    if p.weapons_state.is_some() {
        p.weapons_local.get_or_insert(WeaponsLocal::EMPTY).resize(0, &mut spill.locals);
    }
}

/// Of a ship that a bundle or a record brings: its oütfs can be read, and what its WeaponsState says of a wëap is what the data say of it. Which
/// wëaps are in there, how many of each and in what order is as it was sent, not what its oütfs give now: an oütf that is a launcher and its own
/// rounds takes itself away with its last shot, and the state stays (outfit_edits.ts `outfitsEdited`, of rounds spent). So does its Jamming, which
/// the outfitter and an escort's upgrade leave as it was.
pub(crate) fn check_genesis(w: &World, data: &Data) -> Result<(), String> {
    for e in &w.entities {
        let Some(p) = w.parts(&e.c).filter(|_| e.c.ship.is_some()) else { continue };
        crate::scene::check_outfits(data, p.outfits_in(w.spill()).into_iter().flatten().map(|o| o.0)).map_err(|why| format!("{}: {}", data.format_uuid(e.uuid), why))?;
    }
    Ok(())
}
