//! Fighter bays (escorts stage). Ports of escorts/bay_plugin.ts:
//! `BayWeaponEntry.fire` (called from weapons.rs `fire_from_entity`),
//! `BayLaunchBrakeSystem`, `ReturnAI` (ReturnToBase, `steerHome`),
//! `ReturnVulnerabilitySystem`, `BayDockRangeSystem`, `CollectableEscortAI`,
//! `dockFighter`, `refundFighterToBay`, `OrphanedBayFighterSystem`,
//! `startReturnHome`, `cancelReturnHome`; combat/weapon_plugin.ts
//! `noteFighterAmmo`.
//!
//! A launched fighter is built from a template per bay wëap, made at load
//! (`BayInfo`), exactly as spawn.rs builds düde ships: the entity `fire`
//! inserts, with this launch's kinematics, owner, slot and gövt; on the next
//! step the Provide systems add the rest (`derive::provide_at`).
//! crate::derive_check compares it with TypeScript's own.
//!
//! A player's fighters (`player_escorts` stage) also have a home in the
//! player's own ship; OrphanedPlayerFighter is
//! crate::systems::player_escorts'.
//!
//! A fighter may also come with its carrier from another room, or stand in the
//! genesis (`parse_genesis`).

use crate::reused::{Id, Number, PeerNo};
use crate::components::*;
use crate::known;
use crate::data::{Data, GuidanceKind, WeaponType};
use crate::math::{Angle, Position, Vec2};
use crate::systems::escorts::{escort_mut, escort_of, Command, EscortCommand};
use crate::systems::formation::{next_formation_slot, Formation};
use crate::systems::{combat, derive, npc, ship, weapons};
use crate::tables::GameTables;
use crate::world::{IdKind, Uuid, World};
use crate::collision::{types::MASK_RETURN_ESCORTS, TypeSet};
use detmath as m;
use serde_json::Value;

/// TS `BayFighter` ('BayFighterComponent').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BayFighter {
    /// `bayWeaponId`: index into `Data::weapons`. (One that the data lack takes no fighter back.)
    pub bay: Id,
    /// `ammoOutfit`: index into `Data::outfits`.
    pub ammo_outfit: Option<Id>,
    /// Present (true) or absent; never false.
    pub launch_brake: bool,
    pub launch_coast: Option<f64>,
}

/// What the escorts stage reads that no other stage loads (`Data::escorts`).
#[derive(Debug, Default)]
pub struct EscortData {
    /// IdFactory kind `bay:sim`.
    pub kind: Option<IdKind>,
    // ---- player-escorts track
    /// IdFactory kind `bay:<peer>` per `PlayerData::peers`.
    pub peer_kinds: Vec<IdKind>,
}

/// A bay wëap.
#[derive(Debug)]
pub struct BayInfo {
    pub max_ammo: f64,
    pub derived: Components,
    pub derived_parts: ShipParts,
    /// The lists of its parts that are not inline.
    pub spill: crate::spill::Spill,
    pub status: ship::GenesisStatus,
    /// `fire`'s BayFighterComponent (launchBrake / launchCoast depend only
    /// on the bay and the fighter's hull).
    pub fighter: BayFighter,
}

const RETURN_ESCORTS: TypeSet = TypeSet::from_bits(MASK_RETURN_ESCORTS as u64);
/// 300 * ShipAccelerationConversionFactor.
const BAY_LAUNCH_COAST_MIN_ACCEL: f64 = 300.0 * (30.0 * 30.0 / 5000.0);
const BAY_LAUNCH_COAST_S: f64 = 0.8;
pub(crate) const BAY_LAUNCH_BRAKE: f64 = 200.0;
const BAY_LAUNCH_FAST_BRAKE: f64 = 500.0;
const BAY_DOCK_REACH_CAP: f64 = 145.0;
const HOME_PULL_FRACTION: f64 = 0.25;
const HOME_THRUST_ALIGNMENT: f64 = 0.6;

// ------------------------------------------------------------ loading

/// Parses one of a fighter template's two entities. `stepped`: the one after
/// its first step.
pub(crate) fn parse_entity(comps: &Value, name: &str, stepped: bool, data: &mut Data)
    -> Result<(Components, ShipParts, ship::GenesisStatus), String> {
    let mut c = Components::new(Kind::Ship);
    let id = comps["Ship"]["id"].as_str().ok_or("template Ship.id")?;
    c.ship = Some(crate::scene::ship_index(data, id)? as u32);
    c.movement = Some(crate::scene::parse_movement_state(&comps["MovementState"])?);
    if let Some(v) = comps.get("MovementPhysics") {
        c.physics = Some(crate::scene::parse_movement_physics(v)?);
    }
    let mut parts = ShipParts::EMPTY;
    crate::intake::check_owned(comps)?;
    crate::scene::parse_combat_components(comps, name, &mut c, &mut parts, data)?;
    // What `fire` sets, and nothing else that would switch on a branch a
    // fighter does not take.
    for n in crate::systems::escorts::UNSUPPORTED_GENESIS_ESCORTS {
        if !(*n == "FoldState" && data.stage.has_player()) // player-track hook (player::fold_systems)
            && comps.get(*n).is_some() {
            return Err(format!("unsupported in the escorts stage: {} has {}", name, n));
        }
    }
    if comps.get("NpcComponent").is_some() {
        return Err(format!("unsupported in the escorts stage: {} is an NPC", name));
    }
    let status = ship::parse_genesis(comps, name, &mut c, &mut parts, data)?;
    known::check_template(&c, &parts, &status.status(), data, comps, name, stepped)?;
    Ok((c, parts, status))
}

/// What entity `i`, a ship with `comps` called `called`, has of a launch: a fighter out of its bay, a captured one that is no
/// bay's any more, or neither.
pub(crate) fn parse_genesis(w: &mut World, i: usize, comps: &Value, name: &str, called: bool, data: &mut Data) -> Result<(), String> {
    let bad = |what: String| Err(format!("unsupported in the escorts stage: {} has {}", name, what));
    let uuid = |v: &Value, what: &str, data: &mut Data| v.as_str().map(|s| data.input_uuid(s)).ok_or_else(|| format!("{}: {} {}", name, what, v));
    if let Some(v) = comps.get("Owner") {
        w.entities[i].c.owner = Some(uuid(&v["owner"], "Owner", data)?);
    }
    if let Some(v) = comps.get("Source") {
        w.entities[i].c.source = Some(uuid(v, "Source", data)?);
    }
    let has = |n: &str| comps.get(n).is_some();
    // (Set and deleted together.)
    for (a, b) in [("BayFighterComponent", "ReturnWhenTargetRemoved"), ("ReturnComponent", "CollectableEscort")] {
        if has(a) != has(b) {
            return bad(format!("only one of {} and {}", a, b));
        }
    }
    if let Some(v) = comps.get("BayFighterComponent") {
        let bay = v["bayWeaponId"].as_str().map(|id| data.id(data.weapon_index(id), id))
            .filter(|b| b.here().is_none_or(|b| data.weapons[b as usize].kind == WeaponType::Bay));
        let Some(bay) = bay else { return bad(format!("BayFighterComponent of {}, no bay", v["bayWeaponId"])) };
        let ammo_outfit = match &v["ammoOutfit"] {
            Value::Null => None,
            id => match id.as_str().map(|id| data.id(data.outfit_index(id), id)) {
                Some(o) => Some(o),
                None => return bad(format!("BayFighterComponent.ammoOutfit {}", id)),
            },
        };
        let launch_brake = match &v["launchBrake"] {
            Value::Null => false,
            Value::Bool(true) => true,
            other => return bad(format!("BayFighterComponent.launchBrake {}", other)),
        };
        escort_mut(w, i).bay_fighter = Some(BayFighter { bay, ammo_outfit, launch_brake, launch_coast: v["launchCoast"].as_f64() });
    }
    if has("ReturnComponent") {
        escort_mut(w, i).returning = true;
    }
    if let Some(v) = comps.get("CollisionHitter") {
        // `startReturnHome`: on a ship nothing else sets one.
        if v["hitTypes"] != serde_json::json!(["return_escorts"]) {
            return bad(format!("CollisionHitter {}", v["hitTypes"]));
        }
        let c = &mut w.entities[i].c;
        c.hit_types = Some(RETURN_ESCORTS);
        // `ReturningFighterHurtboxDeriver`: who had it and flies home no more (`leave.rs`) gets none, as for a late joiner of TS.
        if has("CollectableEscort") {
            c.hurtbox = c.hitbox;
        }
    }
    if !called {
        escort_mut(w, i).launched = true;
        // (`is_sims`.)
        if !has("MultiplayerData") {
            crate::systems::player_escorts::disown(w, i);
        }
    }
    Ok(())
}

/// That the fighters among the ships of `w` have a bay that the engine can launch them from again.
pub(crate) fn check_genesis(w: &World, data: &Data) -> Result<(), String> {
    for e in &w.entities {
        if let Some(b) = escort_of(w, &e.c).and_then(|s| s.bay_fighter?.bay.here()) {
            if data.bays.get(b as usize).is_none_or(|b| b.is_none()) {
                return Err(format!("unsupported: {} is a fighter of bay {}, whose fighters are not", data.format_uuid(e.uuid), data.weapons[b as usize].id));
            }
        }
    }
    Ok(())
}

/// The kind of uuid that the fighters of `peer` get, where there are any.
pub(crate) fn name_bay(data: &mut Data, peer: PeerNo) {
    if data.escorts.kind.is_none() {
        return;
    }
    let kind = data.intern_kind(&format!("bay:{}", data.player.peers[peer]));
    let kinds = &mut data.escorts.peer_kinds;
    if kinds.len() <= peer.at() {
        kinds.resize(peer.at() + 1, IdKind::Entity); // (of a free number: nobody's)
    }
    kinds[peer.at()] = kind;
}

/// BayWeaponEntry.makeShip and what `fire` sets whoever launches it: a fighter of the
/// bay wëap `bay`, stocked as its shïp is sold, derived. None: its shïp is not in the data, or refused.
fn fighter(data: &GameTables, bay: u16) -> Option<BayInfo> {
    let info = &data.weapon_mounts[bay as usize];
    let hull = info.fighter.filter(|&h| data.hull_support[h as usize].is_none())?;
    let derive::Stocked { components, parts, spill, status } = derive::stocked(hull, data);
    let sp = parts.ship_physics.expect("derived");
    // (`bayExitKick` against its own top speed and engine.)
    let launch_brake = data.weapons[bay as usize].shot_speed <= sp.speed();
    let fast = sp.acceleration() > BAY_LAUNCH_COAST_MIN_ACCEL;
    Some(BayInfo { max_ammo: info.max_ammo, derived: components, derived_parts: parts, spill, status,
        fighter: BayFighter { bay: Id::Here(bay), ammo_outfit: None, launch_brake, launch_coast: (launch_brake && fast).then_some(BAY_LAUNCH_COAST_S) } })
}

/// The fighters of every bay there is in the data.
pub(crate) fn load_tables(data: &mut GameTables) {
    let bays = (0..data.weapons.len()).map(|w| (data.weapons[w].kind == WeaponType::Bay).then(|| fighter(data, w as u16)).flatten());
    data.bays = bays.collect();
}

/// The names that a room has for them. Call once every peer is known.
pub(crate) fn load(data: &mut Data) {
    if data.bays.iter().any(|b| b.is_some()) {
        data.escorts.kind = Some(data.intern_kind("bay:sim"));
        // player-escorts-track hook
        for p in data.player.peers.iter().map(|p| p.0).collect::<Vec<_>>() {
            name_bay(data, p);
        }
    }
}

// ------------------------------------------------------------ launching

/// `BayWeaponEntry.fire` from the ship at `src`: the fighter's uuid and place, or
/// None when the room has no ship slot left (TS `undefined`, which is not
/// the engine-limits refusal `null`: it costs no reload). The caller has
/// advanced the exit cursor and drawn the inaccuracy, as TS has.
pub fn fire(w: &mut World, data: &Data, src: usize, bay: u16, position: Position, angle: Angle,
    owner: Uuid) -> Option<(Uuid, usize)> {
    // (scene::check_mounted refuses whatever mounts one without.)
    let Some(info) = data.bays[bay as usize].as_ref() else {
        crate::fault::note(|| format!("unsupported: the fighters of bay {}", data.weapons[bay as usize].id));
        return None;
    };
    // shipSlotFree: LiveShips; "others" are all but the players' ships.
    let ships = w.kinds.ships.iter().filter(|&&i| w.entities[i as usize].c.kind == Kind::Ship).count();
    if ships >= w.in_force.limits.ships_total || ships - w.player.live() >= w.in_force.limits.ships_others { // player track
        return None;
    }
    let source = w.entities[src].uuid;
    let source_velocity = w.entities[src].c.movement.expect("a firer").velocity;
    let govt = w.entities[src].c.govt;
    let velocity = Vec2::new(0.0, 0.0).add(source_velocity)
        .add(angle.unit_vector().scale(data.weapons[bay as usize].shot_speed));
    let mut c = info.derived;
    c.movement = Some(MovementState::new(
        Position::new(position.x(), position.y()),
        velocity,
        Angle::new(angle.angle),
        0.0,
        false,
        0.0,
        TurnTo::Absent,
        None,
        None,
    ));
    c.owner = Some(owner);
    c.source = Some(source);
    c.target = Some(None);
    c.govt = govt;
    let slot = next_formation_slot(w, source);
    let peer = crate::systems::player_escorts::owner_of(w, &w.entities[src].c); // player-escorts-track hook
    let uuid = w.mint(peer.map_or(data.escorts.kind.expect("bay:sim"), |p| data.escorts.peer_kinds[p.at()]));
    if let Some(old) = w.index_of(uuid) {
        debug_assert!(c.animation.is_none(), "weapons_system: a new fighter does not fire");
        crate::systems::weapons::displaced(w, old);
    }
    let i = w.insert_parts_of(uuid, c, &info.derived_parts, &info.spill);
    ship::insert_status(w, i, info.status);
    let s = escort_mut(w, i);
    s.formation = Some(Formation { leader: source, slot, rcs: None, carried: false, joining: true });
    s.command = Some(EscortCommand::of(Command::Formation));
    s.bay_fighter = Some(info.fighter);
    s.launched = true;
    crate::systems::player_escorts::set_owner(w, data, i, peer); // player-escorts-track hook
    if let Some(v) = w.entities[src].c.vulnerable_to.as_mut() {
        *v = v.union(RETURN_ESCORTS);
    }
    Some((uuid, i))
}

/// weapon_plugin.ts `noteFighterAmmo`: the round `spent` on launching `shot`.
pub fn note_fighter_ammo(w: &mut World, shot: Uuid, spent: Option<u16>) {
    if spent.is_none() {
        return;
    }
    let Some(i) = w.index_of(shot) else { return };
    if let Some(b) = escort_mut(w, i).bay_fighter.as_mut() {
        b.ammo_outfit = spent.map(Id::Here);
    }
}

// ------------------------------------------------------------ BayLaunchBrakeSystem

/// TS `BayLaunchBrakeSystem`: a slow launch flies free for launchCoast, then
/// sheds its kick relative to the carrier.
pub fn bay_launch_brake_system(w: &mut World) {
    if !w.escort.slots().iter().any(|s| s.bay_fighter.is_some_and(|b| b.launch_brake)) {
        return;
    }
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(bf) = escort_of(w, c).and_then(|s| s.bay_fighter) else { continue };
        if !bf.launch_brake || c.kind != Kind::Ship {
            continue;
        }
        let (Some(ms), Some(source)) = (c.movement, c.source) else { continue };
        let carrier = if c.disabled.is_some() { None } else { w.get(source).and_then(|e| e.c.movement) };
        let done = BayFighter { launch_brake: false, launch_coast: None, ..bf };
        let Some(carrier) = carrier else {
            escort_mut(w, i).bay_fighter = Some(done);
            continue;
        };
        if let Some(coast) = bf.launch_coast.filter(|&x| x > 0.0) {
            escort_mut(w, i).bay_fighter =
                Some(BayFighter { launch_coast: Some(m::js_max(0.0, coast - delta_s)), ..bf });
            continue;
        }
        let relative = ms.velocity.subtract(carrier.velocity);
        let shed = (if bf.launch_coast.is_some() { BAY_LAUNCH_FAST_BRAKE } else { BAY_LAUNCH_BRAKE }) * delta_s;
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        if relative.length() <= shed {
            ms.velocity = carrier.velocity;
            escort_mut(w, i).bay_fighter = Some(done);
            continue;
        }
        ms.velocity = ms.velocity.subtract(relative.normalize(shed));
    }
}

// ------------------------------------------------------------ going home

/// bay_plugin.ts `fighterHome`: the Source, while it is there and not
/// exploding, else (a player's fighter) the player.
pub fn fighter_home(w: &World, c: &Components) -> Option<Uuid> {
    let docks = |&s: &Uuid| w.get(s).is_some_and(|e| e.c.exploding.is_none());
    c.source.filter(docks)
        .or_else(|| crate::systems::player_escorts::marker_of(w, c).map(|m| m.player).filter(docks)) // player-escorts-track hook
}

#[inline]
fn returning(w: &World, c: &Components) -> bool {
    escort_of(w, c).is_some_and(|s| s.returning)
}

/// bay_plugin.ts `startReturnHome`.
pub fn start_return_home(w: &mut World, i: usize) {
    escort_mut(w, i).returning = true;
    let c = &mut w.entities[i].c;
    c.hit_types = Some(RETURN_ESCORTS);
    if c.hitbox.is_some() {
        c.hurtbox = c.hitbox;
    }
}

/// bay_plugin.ts `cancelReturnHome`.
pub fn cancel_return_home(w: &mut World, i: usize) {
    escort_mut(w, i).returning = false;
    let c = &mut w.entities[i].c;
    c.hit_types = None;
    c.hurtbox = None;
}

/// bay_plugin.ts `steerHome`.
fn steer_home(ms: &mut MovementState, top_speed: f64, home: &MovementState, home_uuid: Uuid) {
    ms.turn_back = false;
    let to_home = home.position.subtract(ms.position.v);
    let distance = to_home.v.length();
    if !(distance > 1e-9) || !(top_speed > 0.0) {
        ms.set_turn_to_target(home_uuid);
        ms.accelerating = 1.0;
        return;
    }
    // A Position throughout: every scale wraps.
    let direction = npc::pos_normalize(to_home, 1.0);
    let home_velocity = home.velocity;
    let along = home_velocity.dot(direction.v);
    let discriminant = along * along - home_velocity.length_squared() + top_speed * top_speed;
    let closing = if discriminant > 0.0 { m::js_max(0.0, m::sqrt(discriminant) - along) } else { 0.0 };
    let desired = home_velocity.add(npc::pos_scale(direction, closing).v);
    let error = desired.subtract(ms.velocity);
    let pull = HOME_PULL_FRACTION * top_speed;
    let aim = error.add(npc::pos_scale(direction, pull).v);
    let heading = if aim.length() > pull / 2.0 { aim.angle() } else { to_home.v.angle() };
    ms.set_turn_to(Some(heading));
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < HOME_THRUST_ALIGNMENT { 1.0 } else { 0.0 };
}

/// TS `ReturnAI` ('ReturnToBase').
pub fn return_to_base(w: &mut World) {
    if !w.escort.slots().iter().any(|s| s.returning) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if !returning(w, c) || crate::systems::player_escorts::landing(w, c) { // player-escorts-track hook
            continue;
        }
        let (Some(owner), Some(_)) = (c.owner, c.movement.as_ref()) else { continue };
        let home_uuid = fighter_home(w, c).unwrap_or(owner);
        let home = w.get(home_uuid).and_then(|e| e.c.movement);
        let physics = c.physics;
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        let physics = physics.filter(|p| p.movement_type != MovementType::Inertialess);
        if let (Some(home), Some(p)) = (home, physics) {
            steer_home(ms, p.max_velocity, &home, home_uuid);
            continue;
        }
        ms.turn_back = false;
        ms.set_turn_to_target(home_uuid);
        ms.accelerating = 1.0;
    }
}

/// TS `ReturnVulnerabilitySystem`.
pub fn return_vulnerability(w: &mut World) {
    if !w.escort.slots().iter().any(|s| s.returning) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let c = &w.entities[w.kinds.ships[k] as usize].c;
        if !returning(w, c) {
            continue;
        }
        let Some(home) = fighter_home(w, c) else { continue };
        if let Some(v) = w.get_mut(home).and_then(|e| e.c.vulnerable_to.as_mut()) {
            *v = v.union(RETURN_ESCORTS);
        }
    }
}

// ------------------------------------------------------------ docking

/// Whether the slot `s` is of the wëap `bay`.
fn is_bay(data: &Data, s: &WeaponSlot, bay: Id) -> bool {
    match bay {
        Id::Here(b) => s.weapon == b,
        Id::Gone(_) => data.is_missing(s.weapon) && data.weapon_id(s) == data.id_text(bay, |_| unreachable!()),
    }
}

/// bay_plugin.ts `refundFighterToBay`: the fighter's round goes back into
/// the carrier at `ci`. False when there is no room or no bay for it.
pub(crate) fn refund_fighter_to_bay(w: &mut World, data: &Data, ci: usize, bf: &BayFighter) -> bool {
    // (A record of a refund may name any wëap.)
    let max_ammo = match bf.bay.here().map(|b| (b as usize, data.bays.get(b as usize))) {
        Some((_, Some(Some(bay)))) => bay.max_ammo,
        Some((b, _)) => data.weapon_mounts[b].max_ammo,
        None => 0.0, // (No end of room, if an oütf is still for it.)
    };
    let bay_id = data.id_text(bf.bay, |k| &data.weapons[k].id);
    let hull = w.entities[ci].c.ship;
    let Some(h) = w.entities[ci].c.parts else { return false };
    let (p, spill) = w.ship_parts.split(h);
    let bays = p.state_in(spill)
        .and_then(|ws| ws.iter().find(|s| is_bay(data, s, bf.bay))).map_or(0.0, |s| s.count);
    let Some(list) = p.outfits.as_mut() else { return false };
    let outfits = list.of(&spill.counts);
    let supplies = |id: u16| data.outfits[id as usize].ammo_for.as_deref() == Some(bay_id);
    // `supplying`, sorted: only its first entry and the sum are read.
    let mut first: Option<usize> = None;
    let mut held = 0.0;
    for k in 0..outfits.len() {
        let (id, n) = outfits[k];
        if !supplies(id) {
            continue;
        }
        held += n;
        if first.is_none_or(|b| weapons::js_str_cmp(&data.outfits[id as usize].id,
            &data.outfits[outfits[b].0 as usize].id).is_lt()) {
            first = Some(k);
        }
    }
    let slot = match first {
        Some(k) => k,
        None => {
            // The hold's last round was sold: the entry comes back.
            let Some(id) = bf.ammo_outfit.and_then(|o| o.here()).filter(|&id| bays > 0.0 && supplies(id)) else { return false };
            list.push((id, 0.0), &mut spill.counts);
            list.len() - 1
        }
    };
    if max_ammo > 0.0 && held >= max_ammo * bays {
        return false;
    }
    let outfits = list.edit(&mut spill.counts);
    outfits[slot].1 += 1.0;
    let id = outfits[slot].0;
    if ship::outfits_edited(id, 1.0, hull, Some(&*outfits), &mut p.ship_physics, data) {
        w.events.push(crate::events::Event::OutfitsChanged { target: w.entities[ci].uuid });
    }
    true
}

/// bay_plugin.ts `dockFighter` (FighterDockedEvent is display-only).
pub(crate) fn dock_fighter(w: &mut World, data: &Data, i: usize, home: Uuid) {
    let (uuid, c) = (w.entities[i].uuid, &w.entities[i].c);
    let bay_fighter = escort_of(w, c).and_then(|s| s.bay_fighter);
    if let (Some(bf), Some(ci)) = (bay_fighter.filter(|_| c.source == Some(home)), w.index_of(home)) {
        if refund_fighter_to_bay(w, data, ci, &bf) {
            let now = w.time.time;
            let (p, spill) = w.ship_parts.split(w.entities[ci].c.parts.expect("carrier parts"));
            if let (Some(ws), Some(wl)) = (p.weapons_state.as_ref(), p.weapons_local.as_mut()) {
                if let Some(k) = ws.of(&spill.weapons).iter().position(|s| is_bay(data, s, bf.bay)) {
                    wl.entry(k, ws.len(), &mut spill.locals).last_fired = now;
                }
            }
        }
    }
    combat::delete_entity(w, data, uuid);
    crate::outbox::tell(w, "FighterDockedEvent", Some(&[uuid]), |r, _| r.of("carrier", home));
}

/// TS `BayDockRangeSystem`.
pub fn bay_dock_range_system(w: &mut World, data: &Data) {
    if !w.escort.slots().iter().any(|s| s.returning) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if c.kind != Kind::Ship || !returning(w, c) || crate::systems::player_escorts::landing(w, c) { // player-escorts-track hook
            continue;
        }
        let Some(ms) = c.movement.as_ref() else { continue };
        let Some(home) = fighter_home(w, c) else { continue };
        let hc = &w.get(home).expect("a home").c;
        let Some(home_ms) = hc.movement.as_ref() else { continue };
        let reach = m::js_min(data.frame_width(hc), BAY_DOCK_REACH_CAP);
        let dx = m::abs(ms.position.x() - home_ms.position.x());
        let dy = m::abs(ms.position.y() - home_ms.position.y());
        if m::js_max(dx, dy) >= reach {
            continue;
        }
        dock_fighter(w, data, i, home);
    }
}

/// TS `CollectableEscortAI` (CollisionEvent handler): a returning fighter
/// touching a home whose hull has no frame width docks on contact.
pub fn collectable_escort_ai(w: &mut World, data: &Data, uuid: Uuid, other: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let c = &w.entities[i].c;
    if !returning(w, c) {
        return;
    }
    let Some(home) = fighter_home(w, c) else { return };
    if other != home || data.frame_width(&w.get(home).expect("a home").c) > 0.0 {
        return;
    }
    dock_fighter(w, data, i, home);
}

// ------------------------------------------------------------ orphans

/// TS `OrphanedBayFighterSystem`: a fighter whose carrier is gone finishes
/// its attack, then leaves the system as an NPC warship.
pub fn orphaned_bay_fighter_ai(w: &mut World) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(s) = escort_of(w, c) else { continue };
        if s.bay_fighter.is_none() || npc::npc_of(w, c).is_some()
            || crate::systems::player_escorts::marker_of(w, c).is_some() { // player-escorts-track hook
            continue;
        }
        let Some(source) = c.source else { continue };
        if w.index_of(source).is_some() {
            continue;
        }
        if let Some(EscortCommand { command: Command::Attack, target: Some(t), .. }) = s.command {
            if w.get(t).is_some_and(|v| v.c.exploding.is_none()) {
                continue;
            }
        }
        let s = escort_mut(w, i);
        s.command = None;
        s.formation = None;
        s.returning = false;
        if let Some(t) = w.entities[i].c.target.as_mut() {
            *t = None;
        }
        npc::set_npc(w, i, Npc {
            ai_type: 3,
            mode: Some(NpcMode::Depart),
            waypoint: None,
            next_decision: None,
            depart_at: Some(0.0),
            depart_heading: None,
            aggressor: None,
            aggressor_since: None,
        });
    }
}

/// Refuses a bay wëap feature that is not ported (scene::validate_weapon's
/// bay arm).
pub fn validate_bay(wd: &crate::data::WeaponInfo) -> Result<(), String> {
    if wd.guidance != GuidanceKind::Bay {
        return Err(format!("unsupported in the escorts stage: bay wëap {} has guidance {:?}", wd.id, wd.guidance));
    }
    Ok(())
}
