//! What a player's escorts do when the player leaves the system or lands
//! (escorts/player_escort_plugin.ts): the bodies of FighterJumpRecallSystem,
//! EscortFollowJumpBeginSystem, EscortDepartJumpSystem,
//! EscortFollowJumpSystem, EscortLandOrderSystem and EscortFollowGateSystem.
//!
//! `player::nav` calls them. Who goes along is handed to the player's client
//! (EscortJumpEvent, EscortLandedEvent): here the entity just goes.

use super::*;
use crate::outbox;
use crate::systems::travel::JumpStage;

/// ship/fuel: FUEL_PER_JUMP.
const FUEL_PER_JUMP: f64 = 100.0;

/// TS `EscortTransition`: how the player goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transition {
    Jump,
    Gate,
}

/// TS `beginFollowJump`'s JumpComponent (its `to` is the leader's).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FollowJump {
    pub follows: Uuid,
    pub stage: JumpStage,
    pub direction: f64,
}

/// `fighterCannotJump`.
fn fighter_cannot_jump(w: &World, c: &Components) -> bool {
    escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some())
        && w.parts(c).and_then(|p| p.fuel.as_ref()).is_some_and(|f| f.max < FUEL_PER_JUMP)
}

/// `escortFollows`.
fn follows(w: &World, c: &Components, kind: Transition) -> bool {
    if kind == Transition::Gate {
        return true;
    }
    if c.disabled.is_some() {
        return false;
    }
    match w.parts(c).and_then(|p| p.fuel.as_ref()) {
        Some(_) if escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some()) => !fighter_cannot_jump(w, c),
        Some(f) => f.max > 0.0,
        None => true,
    }
}

/// `fightersThatCannotJump`, in uuid order.
fn fighters_that_cannot_jump(w: &World, data: &Data, player: Uuid) -> Vec<(Uuid, usize)> {
    let mut found: Vec<(Uuid, usize)> = w.kinds.ships.iter().filter_map(|&i| {
        let e = &w.entities[i as usize];
        if !fighter_cannot_jump(w, &e.c) || e.c.disabled.is_some() || player::controlled(&e.c) || of_mission(w, &e.c) { // missions-track hook
            return None;
        }
        let owner = marker_of(w, &e.c).map(|m| m.player).or_else(|| link(w, e.uuid).map(|l| l.0));
        (owner == Some(player)).then_some((e.uuid, i as usize))
    }).collect();
    found.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    found
}

/// `sweepableEscorts`, in uuid order. Marks the ones MarkPlayerEscorts has
/// not seen yet.
pub fn sweepable_escorts(w: &mut World, data: &Data, player: Uuid, kind: Transition) -> Vec<(Uuid, usize)> {
    let mut following = Vec::new();
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        if e.c.kind != Kind::Ship || of_mission(w, &e.c) { // missions-track hook
            continue;
        }
        let uuid = e.uuid;
        let existing = marker_of(w, &e.c);
        if existing.is_none_or(|m| m.player != player) {
            if player::controlled(&e.c) {
                continue;
            }
            let Some(l) = link(w, uuid).filter(|l| l.0 == player) else { continue };
            fleet_mut(w, i).marker = Some(marked(l, existing));
        }
        if follows(w, &w.entities[i].c, kind) {
            following.push((uuid, i));
        }
    }
    following.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    following
}

/// TS `sweepJumpingEscort`: `escort` goes with `player` to the system `to`.
pub fn sweep(w: &mut World, data: &Data, escort: Uuid, player: Uuid, to: &str) {
    if let Some(i) = w.index_of(escort) {
        outbox::tell(w, "EscortJumpEvent", Some(&[escort]), |r, w| {
            r.entity(w, data, i, &["Boarded", "EscortLanding", "JumpSequence"]);
            r.of("uuid", escort);
            r.text("to", to);
            r.of("player", player);
        });
    }
    combat::delete_entity(w, data, escort);
}

/// `escort` of `player` goes down to `planet`, or through that gate: EscortLandedEvent. `less`: what it does not take along.
pub(super) fn landed(w: &mut World, data: &Data, escort: Uuid, player: Uuid, planet: Uuid, less: &[&str]) {
    if let Some(i) = w.index_of(escort) {
        outbox::tell(w, "EscortLandedEvent", Some(&[escort]), |r, w| {
            r.entity(w, data, i, less);
            r.of("uuid", escort);
            r.of("player", player);
            r.of("planet", planet);
        });
    }
    combat::delete_entity(w, data, escort);
}

/// TS `FighterJumpRecallSystem` for a `player` with a JumpComponent (not a
/// vanishing nor a following one). Runs behind EscortIdentity
/// (`before_formation`).
pub fn recall_fighters(w: &mut World, data: &Data, player: Uuid) {
    let mut called = None;
    let mut count = 0.0;
    for (_, i) in fighters_that_cannot_jump(w, data, player) {
        let s = escort_mut(w, i);
        if s.returning {
            continue;
        }
        s.command = Some(EscortCommand::of(Command::ReturnToBay));
        s.formation = None;
        crate::systems::bays::start_return_home(w, i);
        called = called.or(w.entities[i].c.ship);
        count += 1.0;
    }
    if let Some(ship) = called {
        outbox::tell(w, "FightersRecalledAtJumpEvent", Some(&[player]), |r, _| {
            r.text("shipId", &data.ship_ids[ship as usize]);
            r.number("count", count);
        });
    }
}

/// TS `EscortFollowJumpBeginSystem`, right behind `recall_fighters`: `begin`
/// gives the ship at an index its JumpComponent. `direction`: the player's.
pub fn follow_jump_begin(w: &mut World, data: &Data, player: Uuid, direction: f64,
    mut begin: impl FnMut(&mut World, usize, FollowJump)) {
    for (_, i) in sweepable_escorts(w, data, player, Transition::Jump) {
        let c = &w.entities[i].c;
        if crate::systems::travel::jumping(w, c) {
            continue;
        }
        let Some(physics) = w.parts(c).and_then(|p| p.ship_physics.as_ref()) else { continue };
        let stage = if physics.flag[phys::CAN_JUMP_WITHOUT_SLOWING] { JumpStage::Aligning } else { JumpStage::Stopping };
        fleet_mut(w, i).landing = None;
        begin(w, i, FollowJump { follows: player, stage, direction });
    }
}

/// TS `EscortDepartJumpSystem`: the InitiateJumpEvent of a ship whose
/// JumpComponent follows somebody. It goes with the player.
pub fn depart_jump(w: &mut World, data: &Data, escort: Uuid, player: Uuid, to: &str) {
    sweep(w, data, escort, player, to);
}

/// TS `EscortFollowJumpSystem`: the player's own InitiateJumpEvent, before
/// JumpFromSystem. Fighters without the fuel are lost; the rest goes along.
pub fn follow_jump(w: &mut World, data: &Data, player: Uuid, to: &str) {
    let abandoned: Vec<Uuid> = fighters_that_cannot_jump(w, data, player).iter().map(|f| f.0).collect();
    for &uuid in &abandoned {
        combat::delete_entity(w, data, uuid);
    }
    if !abandoned.is_empty() {
        outbox::tell(w, "FightersAbandonedEvent", Some(&abandoned), |r, _| {
            r.of("player", player);
            r.number("count", abandoned.len() as f64);
        });
    }
    for (uuid, _) in sweepable_escorts(w, data, player, Transition::Jump) {
        sweep(w, data, uuid, player, to);
    }
}

/// TS `EscortLandOrderSystem`: the LandEvent of `player` on `planet`, which
/// is no gate. A disabled escort comes when it can (EscortLanding).
pub fn land_order(w: &mut World, data: &Data, player: Uuid, planet: Uuid) {
    for (uuid, i) in sweepable_escorts(w, data, player, Transition::Gate) {
        if escort_of(w, &w.entities[i].c).is_some_and(|s| s.returning) {
            escort_mut(w, i).returning = false;
        }
        if w.entities[i].c.disabled.is_some() {
            fleet_mut(w, i).landing = Some(planet);
            continue;
        }
        landed(w, data, uuid, player, planet, &["Boarded", "CollectableEscort", "EscortLanding"]);
    }
}

/// TS `EscortFollowGateSystem`: the LandEvent of `player` on a gate, before
/// GateDepartureSystem.
pub fn follow_gate(w: &mut World, data: &Data, player: Uuid, gate: Uuid) {
    for (uuid, _) in sweepable_escorts(w, data, player, Transition::Gate) {
        landed(w, data, uuid, player, gate, &["Boarded", "EscortLanding"]);
    }
}
