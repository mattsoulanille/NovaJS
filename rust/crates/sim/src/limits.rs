//! The tables with a fixed size, and why none of them can overflow in flight.
//!
//! A list with no bound in the data, or a large one, is a `crate::spill::List` and
//! takes what comes. The few left here are small, and have a capacity that TS does
//! not have. `check` asks, as a bundle loads, whether the data alone could fill one:
//! what a ship comes with, and what any ship there is or can be (genesis, spawn
//! templates, fighters, special ships, addEntity) can gain in flight. So nothing
//! depends on how full a room is, how long it has lived, or how its inputs were cut
//! into logs. The checks at the tables stay as a second line (`crate::fault`); none
//! should ever fire.
//!
//! | table | gains in flight | bound |
//! |---|---|---|
//! | `SubCounts` | a submunition's submunitions | what each wëap's chain can reach |
//! | `Fuses` | bombs aboard | the bombs in the data |
//! | `Bribes`, `StellarHaggles` | hails | what the pilot has + this system's stellars |
//! | `gate_arrivals` | traffic | those staged + `GATE_ARRIVALS_AT_ONCE` |
//!
//! Names, peers, missions and all else that inputs bring is numbered, and a number that nothing names any more
//! is used again (`crate::unused`): what bounds it is who is there, not who ever came.
//!
//! `MissionLog::missions` needs none: `MAX_MISSIONS` is TS's own rule, and no
//! mission starts over it.

use std::collections::BTreeSet;

use crate::data::{Data, WeaponType};
use crate::groups::{PlayerState, SubCounts, WorldEntityState};
use crate::systems::player::hail::StellarHaggles;
use crate::systems::player::nav::Bribes;
use crate::systems::player::ship::Fuses;
use crate::systems::spawn::MAX_GATE_ARRIVALS;
use crate::components::Kind;
use crate::world::{Entity, UuidKind, World};

/// The spawner stages one ship every NPC_RESPAWN_MIN_MS (4 s) at most, plus one
/// as it latches an entrant's bits, and each is out 2 s after it was staged
/// (or 1.5 s after the one before it at its gate).
const GATE_ARRIVALS_AT_ONCE: usize = 3;

fn over(what: &str, n: usize, max: usize) -> Result<(), String> {
    if n > max {
        return Err(format!("unsupported: {}: {}, at most {}", what, n, max));
    }
    Ok(())
}

/// The wëaps `outfits` mount.
fn mounted(data: &Data, outfits: &BTreeSet<u16>) -> BTreeSet<u16> {
    outfits.iter().filter_map(|&o| data.outfit_mounts.get(o as usize)).flat_map(|o| &o.weapons).map(|w| w.0).collect()
}

fn ship_name(data: &Data, ship: Option<u32>) -> &str {
    ship.map_or("a ship", |s| &data.ship_ids[s as usize])
}

/// Ids of the data are kept as u16s: refuses more of them than those can number. `intake::check`
/// bounds each list of the bundle, but some tables gather from several. Only what the game data has: whatever
/// pilots bring, one or all together, is numbered by u32s, and no count of it over the room refuses anything.
fn check_numbering(data: &Data) -> Result<(), String> {
    for (what, n) in [("wëaps", data.weapons.len() - usize::from(data.missing_weapon.is_some())), ("oütfs", data.made_from.map_or(data.outfits.len(), usize::from)), ("shïps", data.ship_ids.len()),
        ("gövts", data.govts.len()),
        ("names", data.travel.names.len()), ("systems", data.systems.len()), ("përs", data.encounters.pers.len())] {
        over(what, n, crate::intake::MAX_LIST)?;
    }
    Ok(())
}

fn check_ships(room: &World, data: &Data) -> Result<(), String> {
    // Any ship may be disabled, which asks for its repair system. From the ship
    // stage on a provider sees to that, and ship::check_genesis.
    if data.stage.has_combat() && !data.stage.has_ship() {
        let status = |e: &Entity| room.group::<crate::groups::ShipStatus>(&e.c).and_then(|s| s.repair);
        let there = room.live().filter(|e| e.c.ship.is_some()).map(|e| (e.c.ship, status(e)));
        let to_come = data.travel.spawn.iter().flat_map(|sd| &sd.templates).map(|t| (t.derived.ship, t.status.repair));
        if let Some((ship, _)) = there.chain(to_come).find(|s| s.0.is_some() && s.1.is_none()) {
            return Err(format!("{}: no RepairComponent", ship_name(data, ship)));
        }
    }
    // (A genesis ship that has not had its first step.)
    for e in room.live().filter(|e| e.c.ship.is_some() && e.c.physics.is_none()) {
        if room.parts(&e.c).is_none_or(|p| p.ship_physics.is_none()) {
            return Err(format!("{}: no MovementPhysics, and nothing in the bundle to make it from", ship_name(data, e.c.ship)));
        }
    }
    Ok(())
}

/// That a wëap's shots can count the `n` kinds in its submunition chains
/// (scene::validate_weapon_tree).
pub fn submunition_kinds(weapon: &str, n: usize) -> Result<(), String> {
    over(&format!("wëaps in the submunition chains of {}", weapon), n, SubCounts::MAX_SUB_KINDS)
}

/// What the lists of a pilot must have room for here.
fn check_pilot(w: &World, data: &Data, e: &Entity) -> Result<(), String> {
    let Some(p) = w.group::<PlayerState>(&e.c) else { return Ok(()) };
    // Hails go to this system's stellars.
    let haggles = p.stellar_haggle.iter().flat_map(|h| h.list()).map(|e| e.0)
        .chain(data.player.planet_spobs.iter().copied()).collect::<BTreeSet<_>>();
    over("stellars a pilot haggles with or can", haggles.len(), StellarHaggles::MAX)?;
    over("stellars a pilot can bribe", data.travel.planets.len(), Bribes::MAX)
}

/// The one ship of `w`, which an input brings.
pub(crate) fn check_ship(w: &World, data: &Data) -> Result<(), String> {
    check_id(w, data, &w.entities[0])?;
    check_gifts(data, gifts_of(w, data, &w.entities[0]).into_iter().collect())?;
    check_pilot(w, data, &w.entities[0])
}

/// The room counts its ids, and an entity may be here under one that it has yet to give: whatever gets that one then takes the entity's
/// place, as in TS. A ship of a pilot's may be so, for it can come back to a room that was opened anew: a prize that was traffic, or a fighter
/// (scenes/ids_come_round.json, fighter_ids_come_round.json). Nothing else can: a shot or a rock belongs to no pilot and never leaves its room, and
/// a ship is never called as one. So no server sends that, and the systems that make shots do not ask whose place one takes.
/// Nor has the ship that a pilot is in such an id: it is a `v4()` and stays the pilot's in every hull they come to fly (DESIGN_BASELINE.md 7, where a ship gets its uuid),
/// and `World::take_gone` has nothing to do with a pilot whose ship is gone from under them.
fn check_id(w: &World, data: &Data, e: &Entity) -> Result<(), String> {
    let UuidKind::Minted { n, .. } = e.uuid.kind() else { return Ok(()) };
    let id = data.format_uuid(e.uuid);
    let kind = id.rsplit_once(':').map_or("", |x| x.0);
    let kind = if data.instance.is_empty() { kind } else { kind.strip_prefix(&*data.instance).map_or(kind, |k| k.trim_start_matches(':')) };
    if kind == "npc" || kind.starts_with("bay:") {
        return match e.c.player {
            Some(_) => Err(format!("unsupported: a pilot is in the ship {id}, which has an id that this room gives, and no pilot's has")),
            None => Ok(()),
        };
    }
    if e.c.kind == Kind::Ship {
        return Err(format!("unsupported: the ship {id} has an id that this room gives to a thing of the kind {kind}"));
    }
    if n >= w.id_counter {
        return Err(format!("unsupported: {id} is here, but the room has given only {} ids", w.id_counter));
    }
    Ok(())
}

fn gifts_of(w: &World, data: &Data, e: &Entity) -> Vec<u16> {
    w.group::<crate::groups::TravelState>(&e.c).and_then(|t| t.person).map_or(Vec::new(), |p| p.gifts(data))
}

/// Oütfs that whoever boards a përs may be given.
fn check_gifts(data: &Data, grants: BTreeSet<u16>) -> Result<(), String> {
    let granted = mounted(data, &grants);
    crate::scene::check_outfits(data, grants).and_then(|_| crate::scene::check_mounted(data, granted.iter().copied()))
        .map_err(|m| format!("a përs' gift: {}", m))?;
    let bay = granted.iter().find(|&&w| data.weapons[w as usize].kind == WeaponType::Bay);
    if let (Some(&w), false) = (bay, data.stage.has_player_escorts()) {
        // As player::check_genesis of a bay the pilot has: the fighters are escorts of theirs.
        return Err(format!("unsupported in the player stage: a përs' gift: the fighter bay {}", data.weapons[w as usize].id));
    }
    Ok(())
}

/// The end of a bundle's load.
pub fn check(w: &World, data: &Data) -> Result<(), String> {
    check_numbering(data)?;
    check_ships(w, data)?;
    for e in w.live() {
        check_id(w, data, e)?;
        check_pilot(w, data, e)?;
    }
    if let Some(sp) = w.live().find_map(|e| w.group::<WorldEntityState>(&e.c)?.npc_spawner) {
        over("gate arrivals staged at once", sp.n_gate as usize + GATE_ARRIVALS_AT_ONCE, MAX_GATE_ARRIVALS)?;
    }

    if data.stage.has_player() { // (Also with none here yet: one will come, and it is the room that is wrong.)
        check_gifts(data, data.player.board.pers.iter().flat_map(|p| p.granted()).copied()
            .chain(w.live().flat_map(|e| gifts_of(w, data, e))).collect())?;
        over("kinds of bomb", data.bombs.iter().flatten().count(), Fuses::MAX)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::Submunition;
    use crate::systems::weapons::tests::weapon;

    fn chain(n: u16) -> Data {
        let mut data = Data::default();
        for k in 0..=n {
            let mut w = weapon(&format!("nova:{}", 128 + k));
            w.submunitions = [k + 1, 0].iter().filter(|&&s| s <= n && k > 0 || s == k + 1 && s <= n).map(|&weapon|
                Submunition { weapon, count: 1.0, theta: 0.0, limit: 0.0, fire_at_nearest: false, sub_if_expire: true }).collect();
            data.edit().weapons.push(w);
        }
        data
    }

    #[test]
    fn a_submunition_chain_too_long_for_its_counts() {
        // 0 -> 1 -> .. -> n, and each back to 0: all n + 1 of them are reached.
        let check = |n: usize| crate::scene::check_mounted(&chain(n as u16), [0]);
        assert_eq!(check(SubCounts::MAX_SUB_KINDS - 1), Ok(()));
        let e = check(SubCounts::MAX_SUB_KINDS).unwrap_err();
        assert!(e.contains("submunition chains"), "{e}");
    }

    /// (With ships: `an_id_that_no_ship_can_have` in tests/refused.rs.)
    #[test]
    fn a_rock_before_its_number() {
        let mut data = Data::default();
        let rock = data.intern_minted("asteroid:5").unwrap();
        for (count, fits) in [(0, false), (5, false), (6, true)] {
            let mut w = World::new(crate::world::Time::default(), 20.0, detmath::Random::new(0), count, 0);
            let i = w.insert(rock, crate::components::Components::new(Kind::World));
            assert_eq!(check_id(&w, &data, &w.entities[i]).is_ok(), fits, "{count}");
        }
    }
}
