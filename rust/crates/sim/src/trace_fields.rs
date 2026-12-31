//! Which fields each entity kind contributes to the trace. MUST list exactly
//! the paths in rust/trace_schema.json for that kind, in any order (the
//! comparator matches by name and reports missing/extra fields). A field of
//! an absent component may be omitted (it compares equal to TS's null).

use crate::components::{Kind, Stat};
use crate::data::Data;
use crate::trace::FieldWriter;
use crate::world::Entity;

fn stat(f: &mut FieldWriter, name: &str, s: &Option<Stat>) {
    if let Some(s) = s {
        f.num(&format!("{}.current", name), s.current);
        f.num(&format!("{}.max", name), s.max);
        f.num(&format!("{}.recharge", name), s.recharge);
        f.num(&format!("{}.min", name), s.min);
    }
}

pub fn entity_fields(e: &Entity, parts: Option<&crate::components::ShipParts>, spill: &crate::spill::Spill,
    extra: Option<&crate::groups::ProjectileExtra>, data: &Data, f: &mut FieldWriter) {
    let c = &e.c;
    if let Some(ms) = &c.movement {
        f.num("MovementState.position.x", ms.position.x());
        f.num("MovementState.position.y", ms.position.y());
        f.num("MovementState.velocity.x", ms.velocity.x);
        f.num("MovementState.velocity.y", ms.velocity.y);
        f.num("MovementState.rotation.angle", ms.rotation.angle);
        f.num("MovementState.turning", ms.turning);
        f.num("MovementState.accelerating", ms.accelerating);
        f.boolean("MovementState.turnBack", ms.turn_back);
        f.opt_num("MovementState.targetSpeed", ms.target_speed());
        f.opt_num("MovementState.turnTo.angle", ms.turn_to().angle().map(|a| a.angle));
        if c.kind == Kind::Ship {
            f.opt_string("str:MovementState.turnTo",
                ms.turn_to().target().map(|u| data.format_uuid(u)).as_deref());
        }
    }
    if c.kind == Kind::Ship {
        f.opt_string("GovtComponent.id", c.govt.map(|g| data.govts[g as usize].id.as_str()));
    }
    if let Some(p) = &c.physics {
        f.num("MovementPhysics.maxVelocity", p.max_velocity);
        f.num("MovementPhysics.turnRate", p.turn_rate);
        f.num("MovementPhysics.acceleration", p.acceleration);
        f.num("MovementPhysics.movementType", p.movement_type as i32 as f64);
    }
    f.opt_num("ProjectileFireTime", c.create_time);
    if let Some(t) = &c.target {
        f.opt_string("TargetComponent.target", t.map(|u| data.format_uuid(u)).as_deref());
    }
    let parts = parts.unwrap_or(&crate::components::ShipParts::EMPTY);
    if let Some(ws) = parts.state_in(spill) {
        for s in ws {
            let id = &data.weapons[s.weapon as usize].id;
            f.num(&format!("WeaponsStateComponent[{}].count", id), s.count);
            f.boolean(&format!("WeaponsStateComponent[{}].firing", id), s.firing);
            f.opt_num(&format!("WeaponsStateComponent[{}].lastFired", id), s.last_fired);
            f.opt_string(&format!("WeaponsStateComponent[{}].target", id),
                s.target.map(|u| data.format_uuid(u)).as_deref());
        }
        if let Some(wl) = parts.local_in(spill) {
            for (s, l) in ws.iter().zip(wl).filter(|x| !x.1.absent) {
                let id = &data.weapons[s.weapon as usize].id;
                f.num(&format!("WeaponsComponent[{}].lastFired", id), l.last_fired);
                f.num(&format!("WeaponsComponent[{}].burstCount", id), l.burst_count);
                f.boolean(&format!("WeaponsComponent[{}].reloadingBurst", id), l.reloading_burst);
                f.boolean(&format!("WeaponsComponent[{}].wasFiring", id), l.was_firing);
                f.num(&format!("WeaponsComponent[{}].exitIndex", id), l.exit_index);
                f.opt_string(&format!("WeaponsComponent[{}].lastShot", id),
                    l.last_shot.map(|u| data.format_uuid(u)).as_deref());
            }
        }
    }
    if let Some(n) = &parts.npc {
        f.num("NpcComponent.aiType", n.ai_type as f64);
        f.opt_string("NpcComponent.mode", n.mode.map(|m| m.as_str()));
        f.opt_string("NpcComponent.aggressor", n.aggressor.map(|u| data.format_uuid(u)).as_deref());
        f.opt_num("NpcComponent.aggressorSince", n.aggressor_since);
        f.opt_num("NpcComponent.nextDecision", n.next_decision);
        f.opt_num("NpcComponent.departAt", n.depart_at);
        f.opt_num("NpcComponent.waypoint.0", n.waypoint.map(|w| w[0]));
        f.opt_num("NpcComponent.waypoint.1", n.waypoint.map(|w| w[1]));
    }
    if let Some(o) = parts.outfits_in(spill) {
        for &(id, n) in o {
            f.num(&format!("OutfitsStateComponent[{}].count", data.outfits[id as usize].id), n);
        }
    }
    if c.kind == Kind::Projectile {
        if let Some(wi) = c.projectile {
            f.string("Projectile.id", &data.weapons[wi as usize].id);
        }
        f.opt_string("Source", c.source.map(|u| data.format_uuid(u)).as_deref());
        f.opt_string("Owner.owner", c.owner.map(|u| data.format_uuid(u)).as_deref());
        f.opt_string("FiringGroup.group", c.firing_group.map(|u| data.format_uuid(u)).as_deref());
        f.opt_string("FiringGroup.govt",
            c.firing_group_govt.map(|g| data.govts[g as usize].id.as_str()));
        f.opt_num("GuidanceComponent.guidance", if c.guidance { Some(1.0) } else { None });
        f.opt_string("JamDecisionComponent.steer", c.jam_decision.map(|j| j.as_str()));
    }
    stat(f, "Shield", &c.shield);
    stat(f, "Armor", &c.armor);
    if let Some(d) = &c.disabled {
        f.boolean("has:DisabledComponent", true);
        f.opt_num("DisabledComponent.repairAt", d.repair_at());
    }
    if let Some(t) = c.exploding {
        f.num("ShipExplodingComponent", t);
    }
    if let Some(b) = extra.and_then(|x| x.blast.as_ref()) {
        f.num("BlastComponent.shield", b.damage.shield);
        f.num("BlastComponent.armor", b.damage.armor);
        f.num("BlastComponent.knockback", b.damage.knockback);
        f.opt_bool("BlastDone.done", b.done);
        f.opt_string("FiringGroup.group", c.firing_group.map(|u| data.format_uuid(u)).as_deref());
        f.opt_string("Source", c.source.map(|u| data.format_uuid(u)).as_deref());
        if let Some(mass) = b.ship_explosion_mass {
            f.boolean("has:ShipExplosion", true);
            f.num("ShipExplosion.mass", mass);
        }
    }
}

/// The ship track's fields (ship state, every stage: ShipPhysicsComponent
/// and the capabilities are on every genesis ship; Fuel in the ship stage).
pub fn ship_state_fields(w: &crate::world::World, e: &Entity, f: &mut FieldWriter) {
    if let Some(p) = w.parts(&e.c) {
        stat(f, "Fuel", &p.fuel);
        if let Some(sp) = &p.ship_physics {
            f.num("ShipPhysicsComponent.speed", sp.speed());
            f.num("ShipPhysicsComponent.acceleration", sp.acceleration());
            f.num("ShipPhysicsComponent.turnRate", sp.turn_rate());
            f.num("ShipPhysicsComponent.freeMass", sp.num[crate::components::phys::FREE_MASS]);
            f.num("ShipPhysicsComponent.shield", sp.shield());
            f.num("ShipPhysicsComponent.armor", sp.armor());
            f.num("ShipPhysicsComponent.energy", sp.energy());
            f.num("ShipPhysicsComponent.energyRecharge", sp.energy_recharge());
        }
    }
    if let Some(s) = w.group::<crate::groups::ShipStatus>(&e.c) {
        f.opt_bool("RepairComponent.hasRepairSystem", s.repair);
        f.opt_bool("IffComponent.hasIff", s.iff);
        f.opt_bool("CloakComponent.canCloak", s.cloak.map(|c| c.can_cloak));
        f.opt_bool("CloakScannerComponent.hasScanner", s.cloak_scanner.map(|c| c.has_scanner));
    }
}

/// The combat remainder's traced fields (ShipStatus / ProjectileExtra).
pub fn combat2_fields(e: &Entity, w: &crate::world::World, _data: &Data, f: &mut FieldWriter) {
    let c = &e.c;
    if c.kind == Kind::Ship {
        let st = w.group::<crate::groups::ShipStatus>(c);
        let ion = st.and_then(|s| s.ionization);
        f.opt_num("Ionization.current", ion.map(|s| s.current));
        f.opt_num("Ionization.max", ion.map(|s| s.max));
        f.opt_num("Ionization.recharge", ion.map(|s| s.recharge));
        f.opt_num("Ionization.min", ion.map(|s| s.min));
        f.opt_num("IonizationColorComponent.color", st.and_then(|s| s.ionization_color));
        f.opt_bool("IsIonizedComponent", st.and_then(|s| s.is_ionized));
        let flash = st.and_then(|s| s.shield_flash);
        f.opt_num("ShieldFlash.level", flash.map(|x| x.level));
        f.opt_num("ShieldFlash.since", flash.map(|x| x.since));
        let cloak = st.and_then(|s| s.cloak_active);
        f.opt_bool("CloakActiveComponent.active", cloak.map(|x| x.active));
        f.opt_num("CloakActiveComponent.since", cloak.and_then(|x| x.since));
    }
    if let Some(x) = w.group::<crate::groups::ProjectileExtra>(c) {
        if c.kind == Kind::Projectile {
            f.opt_num("ShotFamilyBudget", x.family_budget);
        }
        if let (Kind::Beam, Some(b)) = (c.kind, x.beam) {
            f.string("BeamData.id", &_data.weapons[b.weapon as usize].id);
            f.opt_string("Source", c.source.map(|u| _data.format_uuid(u)).as_deref());
            f.opt_string("Owner.owner", c.owner.map(|u| _data.format_uuid(u)).as_deref());
            f.opt_string("FiringGroup.group", c.firing_group.map(|u| _data.format_uuid(u)).as_deref());
            f.opt_string("FiringGroup.govt",
                c.firing_group_govt.map(|g| _data.govts[g as usize].id.as_str()));
            f.boolean("BeamState.pointToTarget", b.point_to_target);
            f.num("BeamState.aimOffset", b.aim_offset);
            f.opt_num("BeamState.countRate", b.count_rate);
            f.opt_num("BeamState.hitDist", b.hit_dist);
            f.opt_string("BeamState.targetHit", b.target_hit.map(|u| _data.format_uuid(u)).as_deref());
            let x = b.exit_point_data;
            for k in 0..3 {
                f.opt_num(&format!("BeamState.exitPointData.position.{}", k), x.map(|x| x.position[k]));
            }
            for k in 0..2 {
                f.opt_num(&format!("BeamState.exitPointData.upCompress.{}", k), x.map(|x| x.up_compress[k]));
            }
            for k in 0..2 {
                f.opt_num(&format!("BeamState.exitPointData.downCompress.{}", k), x.map(|x| x.down_compress[k]));
            }
        }
    }
}

/// The states only the union stage takes (`stageFields.escorts`): tractors,
/// followers' cloaks, lost leaders.
fn real_fight_fields(e: &Entity, w: &crate::world::World, f: &mut FieldWriter) {
    let c = &e.c;
    let pulls = w.group::<crate::groups::ProjectileExtra>(c).and_then(|x| x.tractor_pulls);
    f.opt_string("TractorShot", pulls.map(|p| if p { "pull" } else { "brake" }));
    if c.kind != Kind::Ship {
        return;
    }
    let cloak = w.group::<crate::groups::ShipStatus>(c).and_then(|s| s.cloak_active);
    f.opt_bool("CloakActiveComponent.held", cloak.and_then(|x| x.held));
    if let Some(x) = w.group::<crate::groups::NpcExtra>(c) {
        f.opt_bool("NpcComponent.areaCloak", x.area_cloak);
        f.opt_num("NpcComponent.cloakSwitchAt", x.cloak_switch_at);
        f.opt_bool("NpcComponent.leaderWasCloaked", x.leader_was_cloaked);
        f.opt_num("NpcComponent.leaderCloakedAt", x.leader_cloaked_at);
        f.opt_num("NpcComponent.lostGoalX", x.lost_goal.map(|g| g[0]));
        f.opt_num("NpcComponent.lostGoalY", x.lost_goal.map(|g| g[1]));
        f.opt_num("NpcComponent.leaderBackAt", x.leader_back_at);
    }
}

/// The escorts stage's fields of a ship (null in every other stage: these
/// components are refused at load there).
pub fn escorts_fields(e: &Entity, w: &crate::world::World, data: &Data, f: &mut FieldWriter) {
    let c = &e.c;
    if data.stage.has_escorts() {
        real_fight_fields(e, w, f);
    }
    if c.kind != Kind::Ship {
        return;
    }
    let name = |u: Option<crate::world::Uuid>| u.map(|u| data.format_uuid(u));
    f.opt_string("Source", name(c.source).as_deref());
    f.opt_string("Owner.owner", name(c.owner).as_deref());
    f.opt_string("FiringGroup.group", name(c.firing_group).as_deref());
    f.opt_string("FiringGroup.govt", c.firing_group_govt.map(|g| data.govts[g as usize].id.as_str()));
    let Some(s) = crate::systems::escorts::escort_of(w, c) else { return };
    let on = |b: bool| if b { Some(true) } else { None };
    if let Some(x) = s.formation {
        f.opt_string("FormationComponent.leader", name(Some(x.leader)).as_deref());
        f.num("FormationComponent.slot", x.slot);
        f.opt_bool("FormationComponent.rcs", x.rcs);
        f.opt_bool("FormationComponent.carried", on(x.carried));
        f.opt_bool("FormationComponent.joining", on(x.joining));
    }
    if let Some(x) = s.command {
        f.string("EscortCommand.command", x.command.as_str());
        f.opt_string("EscortCommand.target", name(x.target).as_deref());
        f.opt_bool("EscortCommand.untargeted", on(x.untargeted));
        f.opt_string("EscortCommand.named", name(x.named).as_deref());
    }
    if let Some(x) = s.bay_fighter {
        f.string("BayFighterComponent.bayWeaponId", &data.weapons[x.bay as usize].id);
        f.opt_string("BayFighterComponent.ammoOutfit",
            x.ammo_outfit.map(|o| data.outfits[o as usize].id.as_str()));
        f.opt_bool("BayFighterComponent.launchBrake", on(x.launch_brake));
        f.opt_num("BayFighterComponent.launchCoast", x.launch_coast);
    }
    f.opt_bool("has:ReturnComponent", on(s.returning));
}

/// The missions stage's fields of a ship.
pub fn missions_fields(e: &Entity, w: &crate::world::World, data: &Data, f: &mut FieldWriter) {
    // (a player's: the player stage's)
    f.opt_num("Credits.credits", w.group::<crate::groups::PlayerState>(&e.c).and_then(|p| p.credits));
    let Some(s) = crate::systems::missions::mission_of(w, &e.c) else { return };
    let text = |i| data.missions.string(i);
    f.opt_num("PendingMissionJump.remainingMs", s.jump.map(|j| j.remaining_ms));
    if let Some(m) = &s.ship {
        f.string("MissionShipComponent.mission", text(m.mission));
        f.opt_string("MissionShipComponent.owner", Some(data.format_uuid(m.owner)).as_deref());
        f.opt_bool("MissionShipComponent.ownerDisconnected", m.owner_disconnected.then_some(true));
    }
    if e.c.player.is_none() {
        f.opt_num("Credits.credits", s.credits);
    }
    for m in s.log.iter().flat_map(|l| l.missions()) {
        let def = &data.missions.defs[m.def];
        let id = text(def.id);
        f.boolean(&format!("Missions[{}].cargoLoaded", id), m.cargo_loaded);
        f.opt_bool(&format!("Missions[{}].autoAbortPending", id), m.auto_abort_pending);
        if def.objective.is_some() {
            f.num(&format!("Missions[{}].shipObjective.satisfied", id), m.satisfied);
            f.boolean(&format!("Missions[{}].shipObjective.complete", id), m.complete);
            f.boolean(&format!("Missions[{}].shipObjective.failed", id), m.failed);
            f.boolean(&format!("Missions[{}].shipObjective.shipDonePending", id), m.ship_done_pending);
            f.opt_bool(&format!("Missions[{}].shipObjective.arrived", id), m.arrived);
        }
    }
}

/// The player_escorts stage's fields (`stageFields.player_escorts`).
pub fn player_escorts_fields(e: &Entity, w: &crate::world::World, data: &Data, f: &mut FieldWriter) {
    let Some(x) = crate::systems::player_escorts::fleet_of(w, &e.c) else { return };
    let name = |u: Option<crate::world::Uuid>| u.map(|u| data.format_uuid(u));
    f.opt_string("PlayerEscort.player", name(x.marker.map(|m| m.player)).as_deref());
    f.opt_string("PlayerEscort.parent", name(x.marker.and_then(|m| m.parent)).as_deref());
    f.opt_bool("PlayerEscort.detached", x.marker.and_then(|m| m.detached));
    f.opt_string("EscortIdentity.id", x.identity.map(|id| id.text(data)).as_deref());
    f.opt_string("EscortLanding.planet", name(x.landing).as_deref());
    f.opt_bool("EscortOrders.restrictTurretsToTarget", x.restrict_turrets);
    f.opt_num("EscortPayroll.length", x.payroll.as_ref().map(|p| p.len() as f64));
}

/// The trace_schema kind of a world entity (encounters stage), if any.
pub fn world_kind(e: &Entity, w: &crate::world::World) -> Option<&'static str> {
    let g = w.group::<crate::groups::WorldEntityState>(&e.c)?;
    if g.asteroid.is_some() { Some("asteroid") } else if g.debris.is_some() { Some("debris") } else { None }
}

/// The encounters stage's traced fields.
pub fn encounter_fields(e: &Entity, w: &crate::world::World, data: &Data, f: &mut FieldWriter) {
    let Some(g) = w.group::<crate::groups::WorldEntityState>(&e.c) else { return };
    if let Some(a) = g.asteroid {
        f.string("Asteroid.id", &data.encounters.asteroids[a.kind as usize].id);
        f.num("Asteroid.health", a.health);
    }
    if let Some(d) = g.debris {
        let key = data.encounters.asteroids[d.kind as usize].yield_key.expect("debris has a commodity");
        f.string("Debris.commodity", &data.cargo_keys[key]);
        f.num("Debris.expires", d.expires);
    }
    if let Some(t) = g.tumble {
        f.num("TumbleAnimation.frameRate", t.frame_rate);
        f.num("TumbleAnimation.phase", t.phase);
    }
}
