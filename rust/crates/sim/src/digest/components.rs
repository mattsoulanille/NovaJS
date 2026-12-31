//! Per-component digest encoders: THE place to extend when a port adds a
//! TS component that the Serializer registers.
//!
//! Each encoder is `fn x<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool`: if the
//! entity has the component, write its hashed form and return true; if not,
//! write nothing and return false. The hashed form is exactly what
//! world_hash.ts hashes for that component's codec kind
//! (`node rust/ts_harness/digest_kinds.mjs` prints the kinds;
//! `digest_survey.mjs` lists what a scene hashes):
//!
//! * `marker`: `null`.
//! * `primitive` (t.number / t.string / t.boolean): the value.
//! * `stat`: `{current, max, min, recharge}`.
//! * `gameDataRef`: `{id}`; `animationRef`: `{id, owner}`.
//! * `fixedPrimitives` (flat record of primitives): the CODEC's keys only,
//!   sorted, absent (undefined) ones skipped, null written as null.
//! * `movementState` / `movementPhysics`: world_hash.ts hashMovementState /
//!   hashMovementPhysics.
//! * `identity` / `generic`: the (encoded) value structurally: objects with
//!   sorted keys, Maps as `[key, value][]` in insertion order.
//!
//! Keys must be written in sorted UTF-16 order (the TokenSink used by the
//! tests and `nova_sim digest-tokens` asserts it). Add the component to the
//! `digest_components!` table below, which must stay sorted by name (the
//! order hashWorld hashes components in; a test checks it). The harness
//! refuses a TS component missing from the table, so an unported component
//! shows as a named refusal, never as a silent gap.

use super::{NullSink, Sink, TokenSink, View};
use crate::components::{FireGroup, Kind, Stat};
use crate::reused::SpobNo;
use crate::groups::{FleetState, PlayerState, WorldEntityState};
use crate::systems::missions::MissionState;

macro_rules! digest_components {
    ($($name:literal => $f:ident,)*) => {
        /// Every TS component the Rust digest can encode, sorted by name.
        pub const COMPONENTS: &[&str] = &[$($name),*];

        /// How many of the table's components the entity has.
        pub fn count(v: &View) -> u32 {
            let mut n = 0;
            $(if $f(v, &mut NullSink) { n += 1; })*
            n
        }

        /// hashWorld's per-component loop: name, then the encoded value.
        pub fn encode_all<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) {
            $(if $f(v, &mut NullSink) { s.key($name); $f(v, s); })*
        }

        /// Each component's encoder for the sink `S`, in `COMPONENTS` order
        /// (the display bridge, crates/bridge, encodes them one by one).
        pub fn encoders<S: for<'d> Sink<'d>>() -> [fn(&View, &mut S) -> bool; COMPONENTS.len()] {
            [$(|v, s| $f(v, s)),*]
        }

        /// The present components with their token encoders (diagnostics).
        pub fn for_each_present(v: &View, mut g: impl FnMut(&'static str, fn(&View, &mut TokenSink) -> bool)) {
            $(if $f(v, &mut NullSink) { g($name, |v, s| $f(v, s)); })*
        }
    };
}

digest_components! {
    "ActiveRanksComponent" => active_ranks,
    "ActiveSecondaryWeapon" => active_secondary,
    "AggressionComponent" => aggression,
    "AggressionSuppressGovtsComponent" => suppress_govts,
    "AnimationComponent" => animation_component,
    "Armor" => armor,
    "ArrivalBrake" => arrival_brake,
    "AssistingComponent" => assisting,
    "Asteroid" => asteroid,
    "AsteroidField" => asteroid_field,
    "Autopilot" => autopilot,
    "BayFighterComponent" => bay_fighter,
    "BeamData" => beam_data,
    "BeamState" => beam_state,
    "Boarded" => boarded,
    "Boarding" => boarding,
    "BombFuses" => bomb_fuses,
    "Booty" => booty,
    "Cargo" => cargo,
    "CarriedClock" => carried_clock,
    "ChooseRandomTargetComponent" => choose_random_target,
    "CloakActiveComponent" => cloak_active,
    "CollectableEscort" => return_component,
    "CombatRating" => combat_rating,
    "ContrabandScanned" => contraband_scanned,
    "ControlBitsComponent" => control_bits,
    "ControlledBy" => controlled_by,
    "Credits" => credits,
    "CronStates" => cron_states,
    "DamageAttribution" => damage_attribution,
    "DeathAIComponent" => death_ai,
    "Debris" => debris,
    "DefenseFleet" => defense_fleet,
    "DisabledComponent" => disabled,
    "DominatedStellars" => dominated,
    "EscortCommand" => escort_command,
    "EscortIdentity" => escort_identity,
    "EscortLanding" => escort_landing,
    "EscortOrders" => escort_orders,
    "EscortPayroll" => escort_payroll,
    "FiringGroup" => firing_group,
    "FoldState" => fold_state,
    "FollowComponent" => follow,
    "FormationComponent" => formation,
    "Fuel" => fuel,
    "FuelHaggle" => fuel_haggle,
    "GameDate" => game_date,
    "GateArrival" => gate_arrival,
    "GovtComponent" => govt,
    "HyperspaceArrival" => hyperspace_arrival,
    "ImmuneToPlayer" => immune_to_player,
    "Ionization" => ionization,
    "IonizationColorComponent" => ionization_color,
    "IsIonizedComponent" => is_ionized,
    "JamDecisionComponent" => jam_decision,
    "JammingComponent" => jamming,
    "JumpRouteComponent" => jump_route,
    "JumpSequence" => jump_sequence,
    "MercyHaggle" => mercy_haggle,
    "MissionShipComponent" => mission_ship,
    "Missions" => missions,
    "MovementPhysics" => movement_physics,
    "MovementState" => movement_state,
    "MultiplayerData" => multiplayer_data,
    "NoRespawn" => no_respawn,
    "NpcComponent" => npc,
    "NpcSpawner" => npc_spawner,
    "OutfitsStateComponent" => outfits_state,
    "Owner" => owner,
    "PendingAutoAbortShips" => auto_abort_ships,
    "PendingMissionJump" => pending_mission_jump,
    "PendingMissionNotices" => mission_notices,
    "PendingStellarSetStrings" => owed_strings,
    "PersComponent" => pers,
    "Planet" => planet,
    "PlanetData" => planet_data,
    "PlanetTargetComponent" => planet_target,
    "PlayerEscort" => player_escort,
    "PlayerNames" => player_names,
    "Projectile" => projectile,
    "ProjectileData" => projectile_data,
    "ProjectileFireTime" => create_time,
    "ReinforcementCall" => reinforcement_call,
    "ReinforcementCalls" => reinforcement_calls,
    "ReturnComponent" => return_component,
    "ReturnWhenTargetRemoved" => return_when_target_removed,
    "RoomRules" => room_rules,
    "RoomSpeed" => room_speed,
    "SentHail" => sent_hail,
    "Shield" => shield,
    "ShieldFlash" => shield_flash,
    "Ship" => ship,
    "ShipData" => ship_data,
    "ShipOfferSpentComponent" => ship_offer_spent,
    "ShipPaint" => ship_paint,
    "ShootAllWeaponsComponent" => shoot_all_weapons,
    "ShotFamilyBudget" => shot_family_budget,
    "Source" => source,
    "StellarBribes" => stellar_bribes,
    "StellarDefender" => stellar_defender,
    "StellarHaggle" => stellar_haggle,
    "StoredShips" => stored_ships,
    "StrictPlay" => strict_play,
    "SystemHoldComponent" => system_hold,
    "SystemLegalRecords" => legal_records,
    "SystemVisit" => system_visit,
    "TargetComponent" => target,
    "TractorShot" => tractor_shot,
    "TumbleAnimation" => tumble,
    "TurretAim" => turret_aim,
    "VulnerableToPD" => vulnerable_to_pd,
    "WeaponsStateComponent" => weapons_state,
    "WormholeWindow" => wormhole_window,
}

// ------------------------------------------------------------ helpers

fn id_obj<'d, S: Sink<'d>>(s: &mut S, id: &'d str) {
    s.obj();
    s.key("id");
    s.str(id);
    s.end();
}

fn stat<'d, S: Sink<'d>>(s: &mut S, st: &Stat) {
    s.obj();
    s.key("current");
    s.num(st.current);
    s.key("max");
    s.num(st.max);
    s.key("min");
    s.num(st.min);
    s.key("recharge");
    s.num(st.recharge);
    s.end();
}

/// A uuid string value (no allocation).
fn uuid<'d, S: Sink<'d>>(s: &mut S, v: &View, u: crate::world::Uuid) {
    s.uuid(v.data, u);
}

// ------------------------------------------------------------ encoders

/// 'BeamData' (gameDataRef: `{id}` of the beam's wëap; combat2 beams).
fn beam_data<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.extra.and_then(|x| x.beam) else { return false };
    id_obj(s, &v.data.weapons[b.weapon as usize].id);
    true
}

/// 'BeamState' (identity: the object with sorted keys, undefined ones
/// skipped; combat2 beams).
fn beam_state<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.extra.and_then(|x| x.beam) else { return false };
    s.obj();
    s.key("aimOffset");
    s.num(b.aim_offset);
    if let Some(r) = b.count_rate {
        s.key("countRate");
        s.num(r);
    }
    if let Some(x) = b.exit_point_data {
        s.key("exitPointData");
        s.obj();
        s.key("downCompress");
        s.arr(2);
        s.num(x.down_compress[0]);
        s.num(x.down_compress[1]);
        s.key("position");
        s.arr(3);
        s.num(x.position[0]);
        s.num(x.position[1]);
        s.num(x.position[2]);
        s.key("upCompress");
        s.arr(2);
        s.num(x.up_compress[0]);
        s.num(x.up_compress[1]);
        s.end();
    }
    if let Some(d) = b.hit_dist {
        s.key("hitDist");
        s.num(d);
    }
    s.key("pointToTarget");
    s.boolean(b.point_to_target);
    if let Some(t) = b.target_hit {
        s.key("targetHit");
        uuid(s, v, t);
    }
    s.end();
    true
}

/// 'ShotFamilyBudget' (primitive number; combat2 submunitions).
fn shot_family_budget<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.extra.and_then(|x| x.family_budget) else { return false };
    s.num(b);
    true
}

/// 'TractorShot' (the TractorMode string).
fn tractor_shot<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(pulls) = v.extra.and_then(|x| x.tractor_pulls) else { return false };
    s.str(if pulls { "pull" } else { "brake" });
    true
}

/// 'AnimationComponent' (animationRef): `{id, owner}` of the record owning
/// the Animation (see the module doc of `digest`). Ships: their shïp, or the one they were before (`EscortState::look`; held
/// from genesis, `Components::animation`); projectiles: their wëap, from
/// ProjectileAnimationProvider on (`anim_frames` Some).
fn animation_component<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.c else { return false };
    let (owner, id) = match c.kind {
        Kind::Ship if c.animation.is_some() => ("ship", &v.data.ship_ids[v.escort.and_then(|s| s.look).or(c.ship).expect("ship") as usize]),
        Kind::Projectile if c.anim_frames.is_some() =>
            ("weapon", &v.data.weapons[c.projectile.expect("wëap") as usize].id),
        Kind::World => {
            let Some(g) = v.world_entity else { return false };
            let rocks = &v.data.encounters.asteroids;
            // A rock's or a debris box's reference (animationRef, recorded
            // by the harness), or a planet's spöb.
            match (g.asteroid, g.debris, g.planet_animation) {
                (Some(a), ..) => { let r = &rocks[a.kind as usize].animation_ref; (r[0].as_str(), &r[1]) }
                (_, Some(d), _) => { let r = &rocks[d.kind as usize].debris_ref; (r[0].as_str(), &r[1]) }
                (_, _, Some(p)) => ("planet", &v.data.travel.planets[p as usize].id),
                _ => return false,
            }
        }
        _ => return false,
    };
    s.obj();
    s.key("id");
    s.str(id);
    s.key("owner");
    s.str(owner);
    s.end();
    true
}

/// 'Armor' (stat).
fn armor<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.c.and_then(|c| c.armor.as_ref()) else { return false };
    stat(s, a);
    true
}

/// 'Cargo' (generic: Map<string, number> as `[key, tons][]`). Ship track.
fn cargo<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.parts.and_then(|p| p.cargo_in(v.spill)) else { return false };
    s.arr(c.len() as u32);
    for &(k, tons) in c {
        s.arr(2);
        s.str(&v.data.cargo_keys[k]);
        s.num(tons);
    }
    true
}

/// 'Fuel' (stat). Ship track.
fn fuel<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(f) = v.parts.and_then(|p| p.fuel.as_ref()) else { return false };
    stat(s, f);
    true
}

/// 'DeathAIComponent' (marker).
fn death_ai<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if !v.c.is_some_and(|c| c.death_ai) {
        return false;
    }
    s.null();
    true
}

/// 'DisabledComponent' (fixedPrimitives: hulk, repairAt). `hulk` is the
/// ai2 stage's (NpcExtra); `repairAt` is null without a repair system.
fn disabled<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(d) = v.c.and_then(|c| c.disabled.as_ref()) else { return false };
    s.obj();
    if let Some(h) = v.npc_extra.and_then(|x| x.hulk) {
        s.key("hulk");
        s.boolean(h);
    }
    s.key("repairAt");
    s.opt_num(d.repair_at());
    s.end();
    true
}

/// 'FiringGroup' (fixedPrimitives: govt, group, hurtsFirer). `govt` is
/// the firer's GovtComponent (ai stage); `hurtsFirer` is never set in the
/// slice (the blast rule is 'firerFlagSparesFlock').
fn firing_group<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.c else { return false };
    let Some(g) = c.firing_group else { return false };
    s.obj();
    if let Some(gi) = c.firing_group_govt {
        s.key("govt");
        s.str(&v.data.govts[gi as usize].id);
    }
    s.key("group");
    uuid(s, v, g);
    s.end();
    true
}

/// 'GovtComponent' (fixedPrimitives: id). Ai stage.
fn govt<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(gi) = v.c.and_then(|c| c.govt) else { return false };
    id_obj(s, &v.data.govts[gi as usize].id);
    true
}

/// 'JamDecisionComponent' (fixedPrimitives: steer).
fn jam_decision<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(j) = v.c.and_then(|c| c.jam_decision) else { return false };
    s.obj();
    s.key("steer");
    s.str(j.as_str());
    s.end();
    true
}

/// 'JammingComponent' (identity: [number, number, number, number]).
fn jamming<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(j) = v.parts.and_then(|p| p.jamming) else { return false };
    s.arr(4);
    for x in j {
        s.num(x);
    }
    true
}

/// 'MovementPhysics' (world_hash.ts hashMovementPhysics).
fn movement_physics<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(p) = v.c.and_then(|c| c.physics.as_ref()) else { return false };
    s.obj();
    s.key("acceleration");
    s.num(p.acceleration);
    s.key("maxVelocity");
    s.num(p.max_velocity);
    s.key("movementType");
    s.num(p.movement_type as i32 as f64);
    s.key("turnRate");
    s.num(p.turn_rate);
    s.end();
    true
}

/// 'MovementState' (world_hash.ts hashMovementState: `accelerating`,
/// `turning` and `turnBack` always; `targetSpeed`, `teleportCount`, `turnTo`
/// only when not undefined; Position/Vector as `{x, y}`, Angle as `{angle}`).
fn movement_state<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(ms) = v.movement() else { return false };
    movement_value(ms, v, s);
    true
}

/// A MovementState's hashed form.
fn movement_value<'d, S: Sink<'d>>(ms: &crate::components::MovementState, v: &View, s: &mut S) {
    s.obj();
    s.key("accelerating");
    s.num(ms.accelerating);
    s.key("position");
    s.obj();
    s.key("x");
    s.num(ms.position.x());
    s.key("y");
    s.num(ms.position.y());
    s.end();
    s.key("rotation");
    s.obj();
    s.key("angle");
    s.num(ms.rotation.angle);
    s.end();
    if let Some(t) = ms.target_speed() {
        s.key("targetSpeed");
        s.num(t);
    }
    if let Some(t) = ms.teleport_count() {
        s.key("teleportCount");
        s.num(t);
    }
    s.key("turnBack");
    s.boolean(ms.turn_back);
    match ms.turn_to() {
        crate::components::TurnTo::Absent => {}
        crate::components::TurnTo::Null => {
            s.key("turnTo");
            s.null();
        }
        crate::components::TurnTo::Angle(a) => {
            s.key("turnTo");
            s.obj();
            s.key("angle");
            s.num(a.angle);
            s.end();
        }
        crate::components::TurnTo::Target(u) => {
            s.key("turnTo");
            uuid(s, v, u);
        }
    }
    s.key("turning");
    s.num(ms.turning);
    s.key("velocity");
    s.obj();
    s.key("x");
    s.num(ms.velocity.x);
    s.key("y");
    s.num(ms.velocity.y);
    s.end();
    s.end();
}

/// Whose an entity is, as 'MultiplayerData' says it.
#[derive(Clone, Copy, PartialEq)]
pub enum OwnedBy {
    /// 'sim'.
    Sims,
    Peer(crate::reused::PeerNo),
    /// A stellar's (of `Data::travel.names`).
    Named(u16),
}

impl OwnedBy {
    pub fn name(self, data: &crate::data::Data) -> &str {
        match self {
            OwnedBy::Sims => crate::systems::player_escorts::SIMS,
            OwnedBy::Peer(p) => &data.player.peers[p],
            OwnedBy::Named(o) => &data.travel.names[o as usize],
        }
    }
}

/// What 'MultiplayerData' of a simulated entity is encoded from (the display bridge follows this alone).
pub fn owned_by(v: &View) -> Option<OwnedBy> {
    // bay_plugin.ts `fire`: a fighter's owner is its carrier's, or 'sim'
    // (none once its peer has left).
    // Any other escort's is its player's peer (genesis).
    if let Some(o) = v.fleet.and_then(|f| f.owner) { // player-escorts track
        return Some(OwnedBy::Peer(o));
    }
    if crate::systems::player_escorts::is_sims(super::is_launched(v), v.fleet) {
        return Some(OwnedBy::Sims);
    }
    if let Some(p) = v.player { // player track
        return Some(OwnedBy::Peer(p.peer.expect("a player's peer")));
    }
    v.world_entity.and_then(|g| g.multiplayer_owner).map(OwnedBy::Named)
}

/// 'MultiplayerData' (fixedPrimitives: owner).
fn multiplayer_data<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let owner = match owned_by(v) {
        Some(o) => o.name(v.data),
        None => match v.st.and_then(|st| st.multiplayer_owner.as_deref()) { Some(o) => o, None => return false },
    };
    s.obj();
    s.key("owner");
    s.str(owner);
    s.end();
    true
}

/// 'RoomRules' (core/room_rules.ts): the four rules, keys sorted.
fn room_rules<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    use crate::systems::travel::RoomRules;
    let Some(r) = v.world_entity.and_then(|g| g.room_rules) else { return false };
    let rule = |original: bool, other: &'static str| if original { "original" } else { other };
    s.obj();
    s.key("limits");
    s.str(rule(r.limits_original, RoomRules::OTHER));
    s.key("massTrick");
    s.str(rule(r.mass_trick_original, RoomRules::OTHER_MASS_TRICK));
    s.key("pointDefense");
    s.str(rule(r.point_defense_original, RoomRules::OTHER));
    s.key("wormholes");
    s.str(rule(r.wormholes_original, RoomRules::OTHER));
    s.end();
    true
}

/// 'NpcComponent' (identity: the NpcState object's own keys, sorted,
/// undefined skipped): `Npc`'s, and the ai2 stage's in `NpcExtra`.
fn npc<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    use crate::groups::{Group, NpcExtra};
    let Some(n) = v.parts.and_then(|p| p.npc.as_ref()) else { return false };
    let x = v.npc_extra.unwrap_or(&NpcExtra::EMPTY);
    macro_rules! key {
        (num $name:literal, $v:expr) => { if let Some(t) = $v { s.key($name); s.num(t); } };
        (id $name:literal, $v:expr) => { if let Some(u) = $v { s.key($name); uuid(s, v, u); } };
        (flag $name:literal, $v:expr) => { if let Some(b) = $v { s.key($name); s.boolean(b); } };
    }
    s.obj();
    key!(id "aggressor", n.aggressor);
    key!(num "aggressorSince", n.aggressor_since);
    s.key("aiType");
    s.num(n.ai_type as f64);
    key!(flag "areaCloak", x.area_cloak);
    key!(id "boardTarget", x.board_target);
    key!(num "boardUntil", x.board_until);
    key!(num "cloakSwitchAt", x.cloak_switch_at);
    key!(num "damageLoad", x.damage_load);
    key!(num "damageLoadAt", x.damage_load_at);
    key!(num "departAt", n.depart_at);
    key!(num "departHeading", n.depart_heading);
    key!(id "destination", x.destination);
    key!(num "distressAt", x.distress_at);
    key!(id "laneEnd", x.lane_end);
    key!(num "leaderBackAt", x.leader_back_at);
    key!(num "leaderCloakedAt", x.leader_cloaked_at);
    key!(flag "leaderWasCloaked", x.leader_was_cloaked);
    key!(num "lostGoalX", x.lost_goal.map(|g| g[0]));
    key!(num "lostGoalY", x.lost_goal.map(|g| g[1]));
    key!(id "mineTarget", x.mine_target);
    if let Some(m) = n.mode {
        s.key("mode");
        s.str(m.as_str());
    }
    key!(num "nextDecision", n.next_decision);
    key!(id "pacifiedFrom", x.pacified_from); // player track
    key!(flag "passingThrough", x.passing_through);
    key!(id "reachedAggressor", x.reached_aggressor);
    key!(flag "retreatJump", x.retreat_jump);
    key!(num "retreatSince", x.retreat_since);
    key!(id "scanLast", x.scan_last);
    key!(id "scanSatOn", x.scan_sat_on);
    key!(id "scanTarget", x.scan_target);
    key!(id "strayFrom", x.stray_from); // player track
    key!(num "strayLast", x.stray_times.map(|t| t[1]));
    key!(num "strayStart", x.stray_times.map(|t| t[0]));
    key!(num "until", x.until);
    if let Some([x, y]) = n.waypoint {
        s.key("waypoint");
        s.arr(2);
        s.num(x);
        s.num(y);
    }
    s.end();
    true
}

// ---- full NPC AI (ai2 stage)

/// 'AssistingComponent' (fixedPrimitives).
fn assisting<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.npc_extra.and_then(|x| x.assisting) else { return false };
    s.obj();
    s.key("client");
    uuid(s, v, a.client);
    if let Some(f) = a.fuel_to {
        s.key("fuelTo");
        s.num(f);
    }
    s.end();
    true
}

/// 'Boarded' (fixedPrimitives).
fn boarded<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.npc_extra.and_then(|x| x.boarded) else { return false };
    s.obj();
    if let Some(a) = b.active {
        s.key("active");
        s.boolean(a);
    }
    // (player track: what a pilot took of it)
    let taken = |s: &mut S, k: usize| {
        let (name, item) = crate::systems::ai2::Taken::KEYS[k];
        if b.taken.has(item) {
            s.key(name);
            s.boolean(true);
        }
    };
    taken(s, 0);
    s.key("boarder");
    uuid(s, v, b.boarder);
    for k in 1..4 {
        taken(s, k);
    }
    if let Some(p) = b.plundered {
        s.key("plundered");
        s.boolean(p);
    }
    s.end();
    true
}

/// 'Boarding' (fixedPrimitives). Player track.
fn boarding<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.player.and_then(|p| p.boarding) else { return false };
    let taken = |s: &mut S, k: usize| {
        let (name, item) = crate::systems::ai2::Taken::KEYS[k];
        s.key(name);
        s.boolean(b.taken.has(item));
    };
    s.obj();
    s.key("ammoAvailable");
    s.num(b.ammo_available);
    taken(s, 0);
    s.key("capture");
    s.str(b.capture.as_str());
    s.key("captureOdds");
    s.num(b.capture_odds);
    taken(s, 1);
    s.key("creditsAvailable");
    s.num(b.credits_available);
    taken(s, 2);
    s.key("crimeApplied");
    s.boolean(b.crime_applied);
    taken(s, 3);
    s.key("target");
    uuid(s, v, b.target);
    s.end();
    true
}

/// 'ChooseRandomTargetComponent' (fixedPrimitives).
fn choose_random_target<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.npc_extra.and_then(|x| x.choose_random_target) else { return false };
    s.obj();
    s.key("interval");
    s.num(c.interval);
    if let Some(t) = c.next_time {
        s.key("nextTime");
        s.num(t);
    }
    s.end();
    true
}

/// 'DamageAttribution' (fixedPrimitives).
fn damage_attribution<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.status.and_then(|x| x.attribution) else { return false };
    s.obj();
    if let Some(u) = a.disable_charged_to {
        s.key("disableChargedTo");
        uuid(s, v, u);
    }
    for (k, b) in [("disableCredited", a.disable_credited), ("disabledAtHit", a.disabled_at_hit),
        ("killCredited", a.kill_credited)] {
        if let Some(b) = b {
            s.key(k);
            s.boolean(b);
        }
    }
    if let Some(u) = a.root {
        s.key("root");
        uuid(s, v, u);
    }
    s.end();
    true
}

/// 'FollowComponent' (marker).
fn follow<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(_) = v.npc_extra.and_then(|x| x.follow) else { return false };
    s.null();
    true
}

/// 'ShootAllWeaponsComponent' (marker).
fn shoot_all_weapons<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(_) = v.npc_extra.and_then(|x| x.shoot_all_weapons) else { return false };
    s.null();
    true
}

/// 'SystemHoldComponent' (fixedPrimitives).
fn system_hold<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(h) = v.npc_extra.and_then(|x| x.system_hold) else { return false };
    s.obj();
    s.key("reason");
    s.str(h.as_str());
    s.end();
    true
}

/// 'OutfitsStateComponent' (generic: Map<string, {count}> as
/// `[id, {count}][]`).
fn outfits_state<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(o) = v.parts.and_then(|p| p.outfits_in(v.spill)) else { return false };
    s.arr(o.len() as u32);
    for &(id, count) in o {
        s.arr(2);
        s.str(&v.data.outfits[id as usize].id);
        s.obj();
        s.key("count");
        s.num(count);
        s.end();
    }
    true
}

/// 'Owner' (fixedPrimitives: owner).
fn owner<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(o) = v.c.and_then(|c| c.owner) else { return false };
    s.obj();
    s.key("owner");
    uuid(s, v, o);
    s.end();
    true
}

/// 'Planet' (fixedPrimitives: id). Planets only.
fn planet<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let id = match (v.world_entity.and_then(|g| g.planet), v.st) {
        (Some(p), _) => v.data.travel.planets[p as usize].id.as_str(),
        (None, Some(st)) => match st.planet.as_deref() { Some(id) => id, None => return false },
        _ => return false,
    };
    id_obj(s, id);
    true
}

/// 'PlanetData' (gameDataRef). Planets only.
fn planet_data<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let id = match (v.world_entity.and_then(|g| g.planet_data), v.st) {
        (Some(p), _) => v.data.travel.planets[p as usize].id.as_str(),
        (None, Some(st)) => match st.planet_data.as_deref() { Some(id) => id, None => return false },
        _ => return false,
    };
    id_obj(s, id);
    true
}

/// 'Projectile' (fixedPrimitives: id, source). `source` is never set in
/// the slice (submunitions are refused).
fn projectile<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(w) = v.c.and_then(|c| c.projectile) else { return false };
    id_obj(s, &v.data.weapons[w as usize].id);
    true
}

/// 'ProjectileData' (gameDataRef): the shot's wëap.
fn projectile_data<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(w) = v.c.and_then(|c| c.projectile) else { return false };
    id_obj(s, &v.data.weapons[w as usize].id);
    true
}

/// 'ProjectileFireTime' (primitive: CreateTime).
fn create_time<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(t) = v.create_time() else { return false };
    s.num(t);
    true
}

/// 'Shield' (stat).
fn shield<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.c.and_then(|c| c.shield.as_ref()) else { return false };
    stat(s, a);
    true
}

/// 'Ship' (fixedPrimitives: id).
fn ship<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(i) = v.c.and_then(|c| c.ship) else { return false };
    id_obj(s, &v.data.ship_ids[i as usize]);
    true
}

/// 'ShipData' (gameDataRef): makeShip gives every ship both Ship and
/// ShipData for the same shïp.
fn ship_data<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(i) = v.c.and_then(|c| c.ship) else { return false };
    id_obj(s, &v.data.ship_ids[i as usize]);
    true
}

/// 'Source' (primitive: t.string).
fn source<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(u) = v.c.and_then(|c| c.source) else { return false };
    uuid(s, v, u);
    true
}

/// 'TargetComponent' (fixedPrimitives: target).
fn target<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(t) = v.c.and_then(|c| c.target) else { return false };
    s.obj();
    if let Some(u) = t {
        s.key("target");
        uuid(s, v, u);
    }
    s.end();
    true
}

/// 'VulnerableToPD' (marker): buildProjectile adds it to every shot of a
/// wëap vulnerable to point defense.
fn vulnerable_to_pd<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    // A ship's marker (ShipPointDefenseVulnerability, combat2 stage).
    if v.status.and_then(|x| x.vulnerable_to_pd) == Some(true) {
        s.null();
        return true;
    }
    let Some(w) = v.c.and_then(|c| if c.kind == Kind::Projectile { c.projectile } else { None }) else {
        return false;
    };
    if !v.data.weapons[w as usize].vulnerable_to_pd {
        return false;
    }
    s.null();
    true
}

/// 'WeaponsStateComponent' (generic: Map<string, WeaponState> as
/// `[id, state][]`; a WeaponState is hashed with all its own keys, sorted:
/// ammoOutfits, count, fireGroup, firing, lastFired, reach, subReach,
/// suicideReach, target, turreted).
fn weapons_state<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(ws) = v.parts.and_then(|p| p.state_in(v.spill)) else { return false };
    s.arr(ws.len() as u32);
    for slot in ws {
        let st = &v.data.weapon_state_statics[slot.statics];
        s.arr(2);
        s.str(v.data.weapon_id(slot));
        s.obj();
        if let Some(a) = &st.ammo_outfits {
            s.key("ammoOutfits");
            s.arr(a.len() as u32);
            for id in a {
                s.str(id);
            }
        }
        s.key("count");
        s.num(slot.count);
        if slot.fire_group != FireGroup::Absent {
            s.key("fireGroup");
        }
        match slot.fire_group {
            FireGroup::Primary => s.str("primary"),
            FireGroup::Secondary => s.str("secondary"),
            FireGroup::PointDefense => s.str("pointDefense"),
            FireGroup::Absent => {}
            FireGroup::Other => s.str(st.fire_group.as_deref().unwrap_or_default()),
        }
        s.key("firing");
        s.boolean(slot.firing);
        if let Some(t) = slot.last_fired {
            s.key("lastFired");
            s.num(t);
        }
        if let Some(r) = st.reach {
            s.key("reach");
            s.num(r);
        }
        if let Some(r) = st.sub_reach {
            s.key("subReach");
            s.num(r);
        }
        if let Some(r) = st.suicide_reach {
            s.key("suicideReach");
            s.num(r);
        }
        // `target`: the per-weapon aim AI fire control writes (ai stage).
        if let Some(t) = slot.target {
            s.key("target");
            uuid(s, v, t);
        }
        if let Some(t) = st.turreted {
            s.key("turreted");
            s.boolean(t);
        }
        s.end();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_is_sorted_by_utf16_name() {
        for w in COMPONENTS.windows(2) {
            let a: Vec<u16> = w[0].encode_utf16().collect();
            let b: Vec<u16> = w[1].encode_utf16().collect();
            assert!(a < b, "{} must come before {}", w[1], w[0]);
        }
    }
}

// ------------------------------------------------------------ travel track

/// 'ArrivalBrake' (fixedPrimitives: fromSpeed, remainingMs).
fn arrival_brake<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.travel.and_then(|t| t.arrival_brake) else { return false };
    s.obj();
    s.key("fromSpeed");
    s.num(b.from_speed);
    s.key("remainingMs");
    s.num(b.remaining_ms);
    s.end();
    true
}

/// 'JumpSequence' (identity: the JumpState's own keys, sorted, undefined
/// skipped; crate::systems::travel::Jump).
fn jump_sequence<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(j) = v.travel.and_then(|t| t.jump) else { return false };
    s.obj();
    if let Some(b) = j.brake {
        s.key("brake");
        s.num(b);
    }
    if let Some(t) = j.depart_at { // player track, with doubleSpeed, follows, via
        s.key("departAt");
        s.num(t);
    }
    s.key("direction");
    s.num(j.direction);
    if j.double_speed {
        s.key("doubleSpeed");
        s.boolean(true);
    }
    if let Some(f) = j.follows {
        s.key("follows");
        uuid(s, v, f);
    }
    s.key("stage");
    s.str(j.stage.as_str());
    if let Some(t) = j.stage_start {
        s.key("stageStart");
        s.num(t);
    }
    s.key("to");
    s.str(j.to.map_or("", |t| &v.data.systems[t as usize].id));
    if j.to.is_none() {
        s.key("vanish");
        s.boolean(true);
    }
    if let Some(via) = v.player.and_then(|p| p.jump_via.as_ref()) {
        s.key("via");
        system_ids(s, v, via.of(&v.pools::<PlayerState>().ids));
    }
    s.end();
    true
}

/// 'PlanetTargetComponent' (fixedPrimitives: cleared, clearedUntil,
/// requested, target); `{target: undefined}` for any ship but a player's.
fn planet_target<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if v.travel.and_then(|t| t.planet_target).is_none() {
        return false;
    }
    s.obj();
    if let Some(t) = v.player.and_then(|p| p.stellar) { // player track
        if let Some(u) = t.cleared {
            s.key("cleared");
            uuid(s, v, u);
        }
        if let Some(at) = t.cleared_until {
            s.key("clearedUntil");
            s.num(at);
        }
        for (k, u) in [("requested", t.requested), ("target", t.target)] {
            if let Some(u) = u {
                s.key(k);
                uuid(s, v, u);
            }
        }
    }
    s.end();
    true
}

/// 'NpcSpawner' (generic: the codec's encode of the spawner state, keys
/// sorted). The entries are static (crate::systems::spawn::SpawnData).
fn npc_spawner<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(sp) = v.world_entity.and_then(|g| g.npc_spawner) else { return false };
    let sd = v.data.travel.spawn.as_ref().expect("spawn data");
    s.obj();
    if let Some(a) = sp.avg_ships {
        s.key("avgShips");
        s.num(a);
    }
    if sp.awaiting_entrant {
        s.key("awaitingEntrant");
        s.boolean(true);
    }
    s.key("entries");
    crate::systems::spawn::encode_json(s, &sd.entries_json);
    if sp.n_gate > 0 {
        s.key("gateArrivals");
        s.arr(sp.n_gate as u32);
        for a in &sp.gate_arrivals[..sp.n_gate as usize] {
            let e = &sd.entries[a.entry as usize];
            s.obj();
            if let Some(f) = &e.fleet {
                // A flët arrival carries its FleetSpawn.
                s.key("emergeAt");
                s.num(a.emerge_at);
                s.key("fleet");
                crate::systems::spawn::encode_json(s, &f.json);
                s.key("gate");
                uuid(s, v, a.gate);
                s.key("heading");
                s.num(a.heading);
                s.key("ship");
                s.str(&v.data.ship_ids[sd.templates[a.template as usize].derived.ship.unwrap() as usize]);
                s.end();
                continue;
            }
            s.key("dude");
            s.obj();
            s.key("aiType");
            s.num(e.ai_type);
            if e.booty != 0.0 && !e.booty.is_nan() {
                s.key("booty");
                s.num(e.booty);
            }
            s.key("govt");
            match &e.govt {
                Some(g) => s.str(g),
                None => s.null(),
            }
            if e.immune_to_player {
                s.key("immuneToPlayer");
                s.boolean(true);
            }
            s.end();
            s.key("emergeAt");
            s.num(a.emerge_at);
            s.key("gate");
            uuid(s, v, a.gate);
            s.key("heading");
            s.num(a.heading);
            s.key("ship");
            s.str(&v.data.ship_ids[sd.templates[a.template as usize].derived.ship.unwrap() as usize]);
            s.end();
        }
    }
    s.key("nextSpawn");
    s.num(sp.next_spawn);
    if let Some(p) = &sd.pers_json {
        s.key("persEntries");
        crate::systems::spawn::encode_json(s, p);
    }
    match sp.bits {
        crate::systems::spawn::SpawnBits::Absent => {}
        crate::systems::spawn::SpawnBits::Genesis => {
            s.key("spawnBits");
            crate::systems::spawn::encode_json(s, sd.spawn_bits_json.as_ref().expect("genesis bits"));
        }
        crate::systems::spawn::SpawnBits::Latched(bits) => { // player track, missions track
            s.key("spawnBits");
            s.arr(bits.count_ones());
            for (_, b) in sd.tests.read.iter().enumerate().filter(|(k, _)| bits >> k & 1 == 1) {
                s.num(*b as f64);
            }
        }
    }
    s.key("targetCount");
    s.num(sp.target_count);
    s.end();
    true
}

/// 'Booty' (identity, keys sorted): a düde ship's `{flags}`.
fn booty<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    use crate::systems::player::board::BootySpent; // player track
    let spent = v.travel.and_then(|t| t.booty_spent);
    if spent == Some(BootySpent::All) {
        return false;
    }
    if let Some(p) = v.travel.and_then(|t| t.pers) {
        crate::systems::spawn::encode_json(s, if spent.is_some() { &v.data.player.board.pers[p as usize].rest }
            else { &v.data.encounters.pers[p as usize].booty });
        return true;
    }
    if let Some(p) = v.travel.and_then(|t| t.person) {
        let Some(b) = p.booty(v.data) else { return false };
        s.obj();
        s.key("credits");
        s.num(b["credits"].as_f64().unwrap_or(0.0));
        if let Some(g) = b.get("grant") {
            s.key("grant");
            s.obj();
            for k in ["chance", "count"] {
                s.key(k);
                s.num(g[k].as_f64().unwrap_or(0.0));
            }
            s.key("outfits");
            let outfits = g["outfits"].as_array().map_or(&[][..], |l| l);
            s.arr(outfits.len() as u32);
            for id in outfits {
                let id = id.as_str().unwrap_or("");
                match v.data.outfit_index(id) {
                    Some(o) => s.str(&v.data.outfits[o as usize].id),
                    // (One that the data lack: refused with its ship as yet, `Data::named_outfit`.)
                    None => s.str_parts(&[id]),
                }
            }
            s.end();
        }
        s.end();
        return true;
    }
    let Some(f) = v.travel.and_then(|t| t.booty_flags) else { return false };
    s.obj();
    s.key("flags");
    s.num(f);
    s.end();
    true
}

// ---- combat remainder (combat2)

/// 'CloakActiveComponent' (fixedPrimitives: active, held, since; absent
/// optional keys skipped).
fn cloak_active<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.status.and_then(|x| x.cloak_active) else { return false };
    s.obj();
    s.key("active");
    s.boolean(a.active);
    if let Some(h) = a.held {
        s.key("held");
        s.boolean(h);
    }
    if let Some(t) = a.since {
        s.key("since");
        s.num(t);
    }
    s.end();
    true
}

/// 'Ionization' (stat).
fn ionization<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(st) = v.status.and_then(|x| x.ionization.as_ref()) else { return false };
    stat(s, st);
    true
}

/// 'IonizationColorComponent' (fixedPrimitives: color).
fn ionization_color<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.status.and_then(|x| x.ionization_color) else { return false };
    s.obj();
    s.key("color");
    s.num(c);
    s.end();
    true
}

/// 'IsIonizedComponent' (primitive boolean).
fn is_ionized<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.status.and_then(|x| x.is_ionized) else { return false };
    s.boolean(b);
    true
}

/// 'ShieldFlash' (fixedPrimitives: level, since).
fn shield_flash<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(f) = v.status.and_then(|x| x.shield_flash) else { return false };
    s.obj();
    s.key("level");
    s.num(f.level);
    s.key("since");
    s.num(f.since);
    s.end();
    true
}

// ---- encounters and world objects

/// 'Asteroid' (fixedPrimitives: health, id).
fn asteroid<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.world_entity.and_then(|g| g.asteroid) else { return false };
    s.obj();
    s.key("health");
    s.num(a.health);
    s.key("id");
    s.str(&v.data.encounters.asteroids[a.kind as usize].id);
    s.end();
    true
}

/// 'AsteroidField' (identity: nextRespawn, targetCount, types).
fn asteroid_field<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(next) = v.world_entity.and_then(|g| g.asteroid_field) else { return false };
    let e = &v.data.encounters;
    s.obj();
    s.key("nextRespawn");
    s.num(next);
    s.key("targetCount");
    s.num(e.field_target);
    s.key("types");
    s.arr(e.field_types.len() as u32);
    for &t in &e.field_types {
        s.str(&e.asteroids[t as usize].id);
    }
    s.end();
    true
}

/// 'Debris' (fixedPrimitives: commodity, expires).
fn debris<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(d) = v.world_entity.and_then(|g| g.debris) else { return false };
    let key = v.data.encounters.asteroids[d.kind as usize].yield_key.expect("debris has a commodity");
    s.obj();
    s.key("commodity");
    s.str(&v.data.cargo_keys[key]);
    s.key("expires");
    s.num(d.expires);
    s.end();
    true
}

/// 'TumbleAnimation' (fixedPrimitives: frameRate, phase).
fn tumble<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(t) = v.world_entity.and_then(|g| g.tumble) else { return false };
    s.obj();
    s.key("frameRate");
    s.num(t.frame_rate);
    s.key("phase");
    s.num(t.phase);
    s.end();
    true
}

/// 'PersComponent' (fixedPrimitives: id, name, subtitle).
fn pers<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(t) = v.travel else { return false };
    let text = |k| v.data.missions.string(k);
    let [id, name, subtitle] = match (t.pers, t.person) {
        (Some(p), _) => {
            let p = &v.data.encounters.pers[p as usize];
            [&p.id[..], &p.name, &p.subtitle]
        }
        (_, Some(p)) => [text(p.id), text(p.name), text(p.subtitle)],
        _ => return false,
    };
    s.obj();
    s.key("id");
    s.str(id);
    s.key("name");
    s.str(name);
    s.key("subtitle");
    s.str(subtitle);
    s.end();
    true
}

/// 'ImmuneToPlayer' (marker).
fn immune_to_player<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if v.travel.and_then(|t| t.immune_to_player) != Some(true) {
        return false;
    }
    s.null();
    true
}

/// 'StellarDefender' (fixedPrimitives: planet, player).
fn stellar_defender<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(d) = v.travel.and_then(|t| t.stellar_defender) else { return false };
    s.obj();
    s.key("planet");
    uuid(s, v, d.planet);
    if let Some(p) = d.player {
        s.key("player");
        uuid(s, v, p);
    }
    s.end();
    true
}

/// 'DefenseFleet' (identity: demanders, launched, nextLaunch).
fn defense_fleet<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(d) = v.world_entity.and_then(|g| g.defense_fleet.as_ref()) else { return false };
    s.obj();
    s.key("demanders");
    s.arr(d.demanders.len() as u32);
    for &p in d.demanders.of(&v.pools::<WorldEntityState>().uuids) {
        uuid(s, v, p);
    }
    s.key("launched");
    s.num(d.launched);
    s.key("nextLaunch");
    s.num(d.next_launch);
    s.end();
    true
}

/// 'ReinforcementCall' (fixedPrimitives: arriveAt, caller, npcCalledAt,
/// victim; absent ones skipped).
fn reinforcement_call<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(r) = v.world_entity.and_then(|g| g.reinforcement_call) else { return false };
    s.obj();
    if let Some(p) = r.pending {
        s.key("arriveAt");
        s.num(p.arrive_at);
        s.key("caller");
        uuid(s, v, p.caller);
    }
    if let Some(t) = r.npc_called_at {
        s.key("npcCalledAt");
        s.num(t);
    }
    if let Some(p) = r.pending {
        s.key("victim");
        uuid(s, v, p.victim);
    }
    s.end();
    true
}

// ---- ships flown by players (player stage; crate::systems::player)

fn peer<'d>(v: &View<'_, 'd>, p: &crate::groups::PlayerState) -> &'d str {
    &v.data.player.peers[p.peer.expect("a player's peer")]
}

/// 'ControlledBy' (fixedPrimitives).
fn controlled_by<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(p) = v.player else { return false };
    s.obj();
    s.key("peerId");
    s.str(peer(v, p));
    s.end();
    true
}

fn system_ids<'d, S: Sink<'d>>(s: &mut S, v: &View<'_, 'd>, ids: &[u16]) {
    s.arr(ids.len() as u32);
    for &i in ids {
        s.str(&v.data.systems[i as usize].id);
    }
}

fn num_or_null<'d, S: Sink<'d>>(s: &mut S, key: &'d str, x: Option<f64>) {
    s.key(key);
    match x {
        Some(x) => s.num(x),
        None => s.null(),
    }
}

fn spob_or_null<'d, S: Sink<'d>>(s: &mut S, v: &View<'_, 'd>, x: Option<SpobNo>) {
    s.key("destinationSpob");
    match x {
        Some(x) => s.str(&v.data.player.spobs[x]),
        None => s.null(),
    }
}

fn one_num<'d, S: Sink<'d>>(s: &mut S, key: &'d str, x: Option<f64>) -> bool {
    let Some(x) = x else { return false };
    s.obj();
    s.key(key);
    s.num(x);
    s.end();
    true
}

/// 'Autopilot' (fixedPrimitives).
fn autopilot<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.player.and_then(|p| p.autopilot) else { return false };
    s.obj();
    num_or_null(s, "heading", a.heading);
    s.key("landIn");
    s.num(a.land_in);
    s.key("target");
    uuid(s, v, a.target);
    num_or_null(s, "throttle", a.throttle);
    s.end();
    true
}

/// 'DominatedStellars' (identity: spöb ids).
fn dominated<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(d) = v.player.and_then(|p| p.dominated.as_ref()) else { return false };
    s.arr(d.len() as u32);
    for &k in d.of(&v.pools::<PlayerState>().spobs) {
        s.str(&v.data.player.spobs[k]);
    }
    true
}

/// 'FoldState', 'HyperspaceArrival', 'RoomSpeed'.
fn fold_state<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    one_num(s, "progress", v.status.and_then(|t| t.fold))
}
fn hyperspace_arrival<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    one_num(s, "at", v.travel.and_then(|t| t.hyperspace_arrival))
}
fn room_speed<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    one_num(s, "speed", v.world_entity.and_then(|t| t.room_speed))
}

/// 'GateArrival' (fixedPrimitives).
fn gate_arrival<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.travel.and_then(|t| t.gate_arrival) else { return false };
    s.obj();
    if let Some(d) = a.destination {
        spob_or_null(s, v, d);
    }
    num_or_null(s, "emergenceAngle", a.emergence_angle);
    s.key("randomDraw");
    s.num(a.draw);
    s.end();
    true
}

/// 'WormholeWindow' (fixedPrimitives).
fn wormhole_window<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(x) = v.world_entity.and_then(|t| t.wormhole_window) else { return false };
    s.obj();
    spob_or_null(s, v, x.destination);
    s.key("randomDraw");
    s.num(x.draw);
    s.key("until");
    s.num(x.until);
    s.end();
    true
}

/// 'JumpRouteComponent' (identity).
fn jump_route<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(r) = v.player.and_then(|p| p.route.as_ref()) else { return false };
    s.obj();
    s.key("route");
    system_ids(s, v, r.of(&v.pools::<PlayerState>().ids));
    s.end();
    true
}

/// 'BombFuses': a Map, oütf id -> ms left.
fn bomb_fuses<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(f) = v.player.and_then(|p| p.fuses) else { return false };
    s.arr(f.n as u32);
    for &(o, left) in &f.list[..f.n as usize] {
        s.arr(2);
        s.str(&v.data.outfits[o as usize].id);
        s.num(left);
    }
    true
}

/// 'StellarBribes': a Map, stellar id -> expiry.
fn stellar_bribes<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.player.and_then(|p| p.bribes) else { return false };
    s.arr(b.n as u32);
    for &(k, until) in &b.list[..b.n as usize] {
        s.arr(2);
        s.str(&v.data.travel.planets[k as usize].id);
        s.num(until);
    }
    true
}

/// 'ActiveSecondaryWeapon': `{secondary: id | null}`.
fn active_secondary<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.player.and_then(|p| p.active_secondary) else { return false };
    s.obj();
    s.key("secondary");
    match a.0 {
        Some(w) => s.str(v.data.weapon_text(w)),
        None => s.null(),
    }
    s.end();
    true
}

/// 'AggressionComponent': a Map, aggressor -> {at, damage, hostile}.
fn aggression<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if v.player.is_none_or(|p| p.aggression != Some(true)) {
        return false;
    }
    let mine = || v.aggression.iter().filter(|a| Some(a.victim) == v.uuid);
    s.arr(mine().count() as u32);
    for a in mine() {
        s.arr(2);
        uuid(s, v, a.aggressor);
        s.obj();
        s.key("at");
        s.num(a.at);
        s.key("damage");
        s.num(a.damage);
        s.key("hostile");
        s.boolean(a.hostile);
        s.end();
    }
    true
}

/// 'Credits'.
fn credits<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.player.and_then(|p| p.credits).or(v.mission.and_then(|m| m.credits)) else { return false };
    s.obj();
    s.key("credits");
    s.num(c);
    s.end();
    true
}

/// 'CarriedClock' (generic).
fn carried_clock<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(left_at) = v.mission.and_then(|m| m.clock) else { return false };
    s.obj();
    if let Some(t) = left_at {
        s.key("leftAt");
        s.num(t);
    }
    s.end();
    true
}

fn empty_object<'d, S: Sink<'d>>(there: bool, s: &mut S) -> bool {
    if there {
        s.obj();
        s.end();
    }
    there
}

/// 'NoRespawn', 'StrictPlay': `t.type({})`.
fn no_respawn<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    empty_object(v.player.is_some_and(|p| p.no_respawn == Some(true)), s)
}
fn strict_play<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    empty_object(v.player.is_some_and(|p| p.strict == Some(true)), s)
}

/// 'ReinforcementCalls': a Map, system id -> day.
fn reinforcement_calls<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(p) = v.player.filter(|p| p.reinforcement_day.is_some() || p.calls.is_some()) else { return false };
    let had = p.calls.map_or(&[][..], |k| &v.data.player.calls[k][..]);
    let here = &v.data.player.system_id;
    let new = p.reinforcement_day.filter(|_| had.iter().all(|c| c.0 != *here));
    s.arr((had.len() + new.is_some() as usize) as u32);
    for (id, day) in had.iter().map(|c| (&c.0, if c.0 == *here { p.reinforcement_day.unwrap_or(c.1) } else { c.1 }))
        .chain(new.map(|d| (here, d))) {
        s.arr(2);
        s.str(id);
        s.num(day);
    }
    true
}

/// 'SentHail' (fixedPrimitives: at, message, seq, to).
fn sent_hail<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(h) = v.player.and_then(|p| p.sent_hail) else { return false };
    s.obj();
    s.key("at");
    s.num(h.at);
    s.key("message");
    s.str(h.message.as_str());
    s.key("seq");
    s.num(h.seq);
    s.key("to");
    uuid(s, v, h.to);
    s.end();
    true
}

/// 'GameDate' (fixedPrimitives: day, month, year).
fn game_date<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some([year, month, day]) = v.player.and_then(|p| p.date) else { return false };
    s.obj();
    for (k, x) in [("day", day), ("month", month), ("year", year)] {
        s.key(k);
        s.num(x);
    }
    s.end();
    true
}

/// 'SystemVisit': a number.
fn system_visit<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(n) = v.player.and_then(|p| p.system_visit) else { return false };
    s.num(n);
    true
}

/// 'StellarHaggle': a Map, stellar id -> {countered, withdrawn}.
fn stellar_haggle<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(h) = v.player.and_then(|p| p.stellar_haggle.as_ref()) else { return false };
    s.arr(h.list().len() as u32);
    for &(k, countered, withdrawn) in h.list() {
        s.arr(2);
        s.str(&v.data.player.spobs[k]);
        s.obj();
        s.key("countered");
        s.boolean(countered);
        s.key("withdrawn");
        s.boolean(withdrawn);
        s.end();
    }
    true
}

/// 'PendingStellarSetStrings' (identity: next, pending).
fn owed_strings<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(o) = v.player.and_then(|p| p.owed_strings.as_ref()) else { return false };
    s.obj();
    s.key("next");
    s.num(o.next);
    s.key("pending");
    s.arr(o.pending.len() as u32);
    for &(seq, planet, dominate) in o.pending.of(&v.pools::<PlayerState>().owed) {
        s.obj();
        s.key("kind");
        s.str(if dominate { "dominate" } else { "release" });
        s.key("planetId");
        s.str(&v.data.player.spobs[planet]);
        s.key("seq");
        s.num(seq);
        s.end();
    }
    s.end();
    true
}

/// 'FuelHaggle' and 'MercyHaggle': Maps, player -> {asks, channel?,
/// countered}.
fn fuel_haggle<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    haggle_map(v, s, false)
}
fn mercy_haggle<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    v.travel.is_some_and(|t| t.mercy_haggle == Some(true)) && haggle_map(v, s, true)
}
fn haggle_map<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S, mercy: bool) -> bool {
    let mine = || v.haggles.iter().filter(|h| Some(h.ship) == v.uuid && h.channel.is_some() == mercy);
    let n = mine().count();
    if n == 0 && !mercy {
        return false;
    }
    s.arr(n as u32);
    for h in mine() {
        s.arr(2);
        uuid(s, v, h.player);
        s.obj();
        s.key("asks");
        s.num(h.asks);
        if let Some(c) = h.channel {
            s.key("channel");
            s.num(c);
        }
        s.key("countered");
        s.boolean(h.countered);
        s.end();
    }
    true
}

/// 'TurretAim'.
fn turret_aim<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(a) = v.player.and_then(|p| p.turret_aim) else { return false };
    s.obj();
    s.key("accurate");
    s.boolean(a);
    s.end();
    true
}

// ---- pilots (missions stage; crate::systems::reputation)

fn pilot<'a>(v: &View<'a, '_>) -> Option<&'a crate::systems::reputation::Pilot> {
    v.player?;
    v.pilots.iter().find(|p| Some(p.uuid) == v.uuid)
}

/// A set of strings.
fn string_set<'d, S: Sink<'d>>(s: &mut S, set: &[u16], name: impl Fn(usize) -> &'d str) {
    s.arr(set.len() as u32);
    for &x in set {
        s.str(name(x as usize));
    }
}

/// 'SystemLegalRecords': a Map, sÿst id -> record.
fn legal_records<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(r) = pilot(v).and_then(|p| p.records.as_ref()) else { return false };
    s.arr(r.len() as u32);
    for &(sys, x) in r {
        s.arr(2);
        s.str(v.data.id_text(sys, |k| &v.data.law_systems[k].id));
        s.num(x);
    }
    true
}

/// 'CombatRating'.
fn combat_rating<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(k) = pilot(v).and_then(|p| p.kills) else { return false };
    s.obj();
    s.key("kills");
    s.num(k);
    s.end();
    true
}

/// 'ActiveRanksComponent', 'AggressionSuppressGovtsComponent': Sets.
fn active_ranks<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(r) = pilot(v).and_then(|p| p.ranks.as_ref()) else { return false };
    s.arr(r.len() as u32);
    for &id in r {
        s.str(v.data.id_text(id, |k| &v.data.ranks[k].id));
    }
    true
}
fn suppress_govts<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(g) = pilot(v).and_then(|p| p.suppress.as_ref()) else { return false };
    string_set(s, g, |i| &v.data.govts[i].id);
    true
}

/// 'ContrabandScanned': `{at, found?, hostile?}`.
fn contraband_scanned<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = pilot(v).and_then(|p| p.scanned.as_ref()) else { return false };
    s.obj();
    s.key("at");
    s.num(c.at);
    if let Some(found) = &c.found {
        s.key("found");
        s.arr(found.len() as u32);
        for &i in found {
            s.str_parts(&crate::systems::reputation::item_key(v.data, i));
        }
    }
    if let Some(g) = c.hostile {
        s.key("hostile");
        s.str(&v.data.govts[g as usize].id);
    }
    s.end();
    true
}

/// 'ControlBitsComponent': a Set of numbers.
fn control_bits<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = pilot(v).and_then(|p| p.bits.as_ref()) else { return false };
    s.arr(b.len() as u32);
    for &x in b {
        s.num(x as f64);
    }
    true
}

/// 'PlayerNames' (absent keys skipped).
fn player_names<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(n) = pilot(v).and_then(|p| p.names) else { return false };
    s.obj();
    for (k, x) in ["pilot", "ship"].into_iter().zip(n) {
        if let Some(x) = x {
            s.key(k);
            s.str(&v.data.law.strings[x]);
        }
    }
    s.end();
    true
}

/// 'PendingMissionNotices'.
fn mission_notices<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(l) = pilot(v).and_then(|p| p.notices.as_ref()) else { return false };
    s.arr(l.len() as u32);
    for &n in l {
        crate::systems::spawn::encode_json(s, &v.data.law.notices[n]);
    }
    true
}

/// The components no system here touches (`reputation::CARRIED`).
macro_rules! carried {
    ($($f:ident $name:literal),*) => { $(fn $f<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
        let carried = pilot(v).and_then(|p| p.carried.as_ref());
        let found = carried.and_then(|l| l.iter().map(|&k| &v.data.law.carried[k]).find(|c| c.0 == $name));
        if let Some((_, x)) = found {
            crate::systems::spawn::encode_json(s, x);
        }
        found.is_some()
    })* };
}
carried!(cron_states "CronStates", auto_abort_ships "PendingAutoAbortShips", ship_paint "ShipPaint",
    stored_ships "StoredShips");

/// 'ShipOfferSpentComponent'.
fn ship_offer_spent<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(m) = v.mission.and_then(|m| m.offer_spent) else { return false };
    s.obj();
    s.key("missionId");
    s.str(v.data.missions.string(m));
    s.end();
    true
}

// ---- a player's escorts (player_escorts stage; crate::systems::player_escorts)

/// 'PlayerEscort' (absent keys skipped).
fn player_escort<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    use crate::systems::player_escorts::{Deal, Provenance};
    let Some((f, m)) = v.fleet.and_then(|f| Some((f, f.marker?))) else { return false };
    s.obj();
    if let Some(a) = &f.ammo_stock {
        s.key("ammoStock");
        s.arr(a.len() as u32);
        for &(id, n) in a.of(&v.pools::<FleetState>().counts) {
            s.arr(2);
            s.str(v.data.id_text(id, |k| &v.data.outfits[k].id));
            s.num(n);
        }
    }
    s.key("deal");
    s.obj();
    s.key("kind");
    s.str(match m.deal { Deal::None => "none", Deal::Sale => "sale", Deal::Upgrade(_) => "upgrade" });
    if let Deal::Upgrade(to) = m.deal {
        s.key("toShip");
        s.str(v.data.id_text(to, |k| &v.data.deal_ships[k]));
    }
    s.end();
    if let Some(d) = m.detached {
        s.key("detached");
        s.boolean(d);
    }
    if let Some(p) = m.parent {
        s.key("parent");
        uuid(s, v, p);
    }
    s.key("player");
    uuid(s, v, m.player);
    if let Some(p) = m.provenance {
        s.key("provenance");
        s.str(match p { Provenance::Hired => "hired", Provenance::Captured => "captured" });
    }
    s.end();
    true
}

/// 'EscortIdentity'.
fn escort_identity<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(id) = v.fleet.and_then(|f| f.identity) else { return false };
    s.obj();
    s.key("id");
    let (mut digits, mut stamp) = ([0u8; 10], [0u8; crate::systems::player_escorts::Stamp::LEN]);
    let [a, b, c, d, e] = super::uuid_parts(v.data, id.of, &mut digits);
    s.str_parts(&[a, b, c, d, e, id.stamp.as_ref().map_or("", |t| t.text(&mut stamp))]);
    s.end();
    true
}

/// 'EscortLanding'.
fn escort_landing<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(p) = v.fleet.and_then(|f| f.landing) else { return false };
    s.obj();
    s.key("planet");
    uuid(s, v, p);
    s.end();
    true
}

/// 'EscortOrders'.
fn escort_orders<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(r) = v.fleet.and_then(|f| f.restrict_turrets) else { return false };
    s.obj();
    s.key("restrictTurretsToTarget");
    s.boolean(r);
    s.end();
    true
}

/// 'EscortPayroll': the ship ids.
fn escort_payroll<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(p) = v.fleet.and_then(|f| f.payroll.as_ref()) else { return false };
    s.arr(p.len() as u32);
    for &id in p.of(&v.pools::<FleetState>().ids) {
        s.str(&v.data.ship_ids[id as usize]);
    }
    true
}

// ---- escorts and bays (escorts stage)

/// 'FormationComponent' (carried, joining, leader, rcs, slot; absent keys
/// skipped).
fn formation<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(f) = v.escort.and_then(|x| x.formation) else { return false };
    s.obj();
    if f.carried {
        s.key("carried");
        s.boolean(true);
    }
    if f.joining {
        s.key("joining");
        s.boolean(true);
    }
    s.key("leader");
    uuid(s, v, f.leader);
    if let Some(r) = f.rcs {
        s.key("rcs");
        s.boolean(r);
    }
    s.key("slot");
    s.num(f.slot);
    s.end();
    true
}

/// 'EscortCommand' (command, named, target, untargeted; absent keys skipped).
fn escort_command<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(c) = v.escort.and_then(|x| x.command) else { return false };
    s.obj();
    s.key("command");
    s.str(c.command.as_str());
    if let Some(u) = c.named {
        s.key("named");
        uuid(s, v, u);
    }
    if let Some(u) = c.target {
        s.key("target");
        uuid(s, v, u);
    }
    if c.untargeted {
        s.key("untargeted");
        s.boolean(true);
    }
    s.end();
    true
}

/// 'BayFighterComponent' (ammoOutfit, bayWeaponId, launchBrake,
/// launchCoast; absent keys skipped).
fn bay_fighter<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(b) = v.escort.and_then(|x| x.bay_fighter) else { return false };
    s.obj();
    if let Some(o) = b.ammo_outfit {
        s.key("ammoOutfit");
        s.str(v.data.id_text(o, |k| &v.data.outfits[k].id));
    }
    s.key("bayWeaponId");
    s.str(v.data.id_text(b.bay, |k| &v.data.weapons[k].id));
    if b.launch_brake {
        s.key("launchBrake");
        s.boolean(true);
    }
    if let Some(c) = b.launch_coast {
        s.key("launchCoast");
        s.num(c);
    }
    s.end();
    true
}

/// 'ReturnComponent' and 'CollectableEscort' (markers): startReturnHome sets
/// both, cancelReturnHome and the orphan AI drop both.
fn return_component<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if !v.escort.is_some_and(|x| x.returning) {
        return false;
    }
    s.null();
    true
}

/// 'ReturnWhenTargetRemoved' (marker): every bay fighter, from its launch.
fn return_when_target_removed<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    if !v.escort.is_some_and(|x| x.bay_fighter.is_some()) {
        return false;
    }
    s.null();
    true
}

// ---- mission ships (missions stage)

/// 'MissionShipComponent' (fixedPrimitives; absent keys skipped).
fn mission_ship<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(m) = v.mission.and_then(|m| m.ship) else { return false };
    let text = |i| v.data.missions.string(i);
    s.obj();
    if m.attacks_owner { s.key("attacksOwner"); s.boolean(true); }
    if m.aux { s.key("aux"); s.boolean(true); }
    s.key("mission");
    s.str(text(m.mission));
    if let Some(n) = m.name { s.key("name"); s.str(text(n)); }
    s.key("owner");
    uuid(s, v, m.owner);
    if m.owner_disconnected { s.key("ownerDisconnected"); s.boolean(true); }
    if let Some(n) = m.subtitle { s.key("subtitle"); s.str(text(n)); }
    if m.untethered { s.key("untethered"); s.boolean(true); }
    s.end();
    true
}

/// 'PendingMissionJump' (identity: movement, remainingMs).
fn pending_mission_jump<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(j) = v.mission.and_then(|m| m.jump.as_ref()) else { return false };
    s.obj();
    s.key("movement");
    movement_value(&j.movement, v, s);
    s.key("remainingMs");
    s.num(j.remaining_ms);
    s.end();
    true
}

/// 'Missions' (generic: a Map as `[id, ActiveMission][]`, objects with
/// sorted keys, a ShipObjective's `live` a Map too; absent keys skipped).
fn missions<'d, S: Sink<'d>>(v: &View<'_, 'd>, s: &mut S) -> bool {
    let Some(log) = v.mission.and_then(|m| m.log.as_ref()) else { return false };
    macro_rules! key {
        (num $name:literal, $v:expr) => { if let Some(x) = $v { s.key($name); s.num(x); } };
        (flag $name:literal, $v:expr) => { if let Some(x) = $v { s.key($name); s.boolean(x); } };
        (str $name:literal, $v:expr) => { if let Some(x) = &$v { s.key($name); s.str(x); } };
        // `string | null`, `number | null`: null is written.
        (str_null $name:literal, $v:expr) => { s.key($name); match &$v { Some(x) => s.str(x), None => s.null() } };
        (num_null $name:literal, $v:expr) => { s.key($name); match $v { Some(x) => s.num(x), None => s.null() } };
    }
    s.arr(log.n as u32);
    for (k, m) in log.missions().iter().enumerate() {
        let d = &v.data.missions.defs[m.def];
        let id = v.data.missions.string(d.id);
        s.arr(2);
        s.str(id);
        s.obj();
        s.key("acceptedAt");
        s.str(&d.accepted_at);
        key!(num "acceptedDay", Some(d.accepted_day));
        key!(num "autoAbortFuel", d.auto_abort_fuel);
        key!(flag "autoAbortOnBoard", d.auto_abort_on_board);
        key!(num "autoAbortPay", d.auto_abort_pay);
        key!(flag "autoAbortPending", m.auto_abort_pending);
        key!(num "autoAbortTakePercent", d.auto_abort_take_percent);
        key!(flag "cargoLoaded", Some(m.cargo_loaded));
        key!(num "cargoQty", Some(d.cargo_qty));
        key!(num "cargoType", Some(d.cargo_type));
        key!(num_null "deadlineDay", d.deadline_day);
        key!(str "failCause", m.fail_cause.map(|c| c.as_str()));
        key!(flag "failIfBoardedByPirates", d.fail_if_boarded_by_pirates);
        key!(flag "failIfPlayerDisabledOrDestroyed", d.fail_if_lost);
        key!(flag "failIfScanned", d.fail_if_scanned);
        key!(flag "failed", m.lost);
        s.key("id");
        s.str(id);
        key!(flag "pickupOnBoard", d.pickup_on_board);
        key!(str_null "returnPlanet", d.return_planet);
        key!(num "scanMask", d.scan_mask);
        key!(str "shipName", d.ship_name);
        if let Some(o) = &d.objective {
            s.key("shipObjective");
            s.obj();
            key!(flag "arrived", m.arrived);
            key!(num "behavior", Some(o.behavior));
            key!(flag "complete", Some(m.complete));
            s.key("dudeId");
            s.str(&o.dude_id);
            key!(flag "failed", Some(m.failed));
            key!(num "goal", Some(o.goal));
            s.key("live");
            let live = || log.live.of(&v.pools::<MissionState>().live).iter().filter(|l| l.mission as usize == k);
            s.arr(live().count() as u32);
            for l in live() {
                s.arr(2);
                uuid(s, v, l.uuid);
                s.obj();
                if l.boarded { s.key("boarded"); s.boolean(true); }
                if l.disabled { s.key("disabled"); s.boolean(true); }
                if l.observed { s.key("observed"); s.boolean(true); }
                s.end();
            }
            key!(flag "onShipDoneRun", m.on_ship_done_run);
            key!(num "satisfied", Some(m.satisfied));
            key!(flag "shipDonePending", Some(m.ship_done_pending));
            key!(str "shipId", o.ship_id);
            key!(num "shipStart", Some(o.ship_start));
            key!(str_null "systemId", o.system_id);
            key!(num "total", Some(o.total));
            s.end();
        }
        key!(str "shipSubtitle", d.ship_subtitle);
        key!(flag "travelDone", Some(d.travel_done));
        key!(str_null "travelPlanet", d.travel_planet);
        s.end();
    }
    true
}
