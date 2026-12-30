//! The combat2 stage glue: the ai stage plus the combat remainder
//! (rust/README.md "Combat remainder"). Genesis parsing of the remainder's
//! components and the stage's refusals; the systems live in
//! `systems::ionization` (and the other remainder modules).

use crate::components::Stat;
use crate::data::Data;
use crate::groups::{CloakActive, Group, ShieldFlash, ShipStatus};
use crate::world::World;
use serde_json::Value;

/// Genesis components whose systems the combat2 stage does not port: the
/// ai stage's list minus what combat2 ports (Ionization,
/// IsIonizedComponent, CloakActiveComponent).
pub const UNSUPPORTED_GENESIS_COMBAT2: &[&str] = &[
    // the ai stage's, minus what travel handles (JumpSequence, Ionization)
    // and what this stage ports (CloakActiveComponent, IsIonizedComponent,
    // VulnerableToPD)
    "ControlledBy", "Owner", "FiringGroup",
    "DisabledComponent", "FoldState", "ShipExplodingComponent",
    "DamageAttribution", "Planet",
    "ImmuneToPlayer", "StellarDefender", "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "FormationComponent",
    "EscortCommand",
    "EscortLanding",
    "AssistingComponent",
    "SystemHoldComponent",
    "MissionShipComponent",
    "PlayerEscort",
    "SystemLegalRecords",
    "AggressionSuppressGovtsComponent",
    "ContrabandScanned",
    "AggressionComponent",
    "Boarded",
    "Source",
    "ShootAllWeaponsComponent",
    // the travel stage's (crate::systems::travel::UNSUPPORTED_GENESIS_TRAVEL)
    "HyperspaceArrival", "PendingMissionJump",
    "Boarding", "GateArrival",
    // EffectiveMovementPhysics branches not ported (afterburner, strict play)
    "ShipControlState", "StrictPlay", "Fuel",
];

/// One tick of the combat2 stage: the travel stage's systems
/// (travel::step_travel) with the combat remainder's at their TS positions
/// (`SYSTEM_ORDER_COMBAT2`).
pub fn step_combat2(w: &mut World, data: &Data) {
    use crate::systems::*;
    use crate::systems::travel::*;
    sys!("time_system", time::time_system(w));
    // CreateTimeProvider ... ShipTaretComponentProvider, fused.
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("ship_point_defense_vulnerability", point_defense::ship_point_defense_vulnerability(w, data));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    sys!("weapons_system", weapons::weapons_system(w, data));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    // HitboxProvider, ShieldRecharge, ArmorRecharge, fused.
    sys!("hitbox_health_block", combat::hitbox_health_block(w));
    sys!("cloak_providers", cloak::cloak_providers(w));
    sys!("cloak_drain_system", cloak::cloak_drain_system(w));
    sys!("drop_cloaked_target_system", cloak::drop_cloaked_target_system(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    sys!("beam_reset_system", beams::beam_reset_system(w));
    // NpcDecisionSystem, NpcSteeringSystem, NpcFireControlSystem, fused.
    sys!("npc_block", npc::npc_block(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    sys!("ionization_block", { ionization::ionized_system(w); ionization::ionization_recharge(w) });
    sys!("ship_disable_system", combat::ship_disable_system(w, data));
    sys!("jump_disable_cancel_system", jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    // JumpSequenceSystem, EffectiveMovementPhysics, GravitySystem, DisabledMovementSystem, fused.
    sys!("travel_block", travel_block(w, data, false));
    // MovementSystem, ProjectileHurtboxProvider, UpdateHitboxHullSystem,
    // UpdateHurtboxHullSystem, fused.
    sys!("movement_and_hulls", combat::movement_and_hulls(w, data));
    sys!("beam_system", beams::beam_system(w, data));
    sys!("update_rest_hulls", combat::update_rest_hulls(w));
    sys!("collision_system", combat::collision_system(w, data));
    sys!("projectile_proximity_fuse_system", combat::projectile_proximity_fuse_system(w, data));
    sys!("beam_damage_system", beams::beam_damage_system(w, data));
    sys!("shield_flash_end_system", ionization::shield_flash_end_system(w));
}

fn num(v: &Value, what: &str) -> Result<f64, String> {
    v.as_f64().ok_or_else(|| format!("expected number for {}", what))
}

fn stat(v: &Value) -> Result<Stat, String> {
    Ok(Stat {
        current: num(&v["current"], "Stat.current")?,
        recharge: num(&v["recharge"], "Stat.recharge")?,
        max: num(&v["max"], "Stat.max")?,
        min: num(&v["min"], "Stat.min")?,
    })
}

/// The combat remainder's genesis components of entity `idx` (already
/// inserted).
pub fn parse_genesis(w: &mut World, idx: usize, comps: &Value, name: &str, data: &mut Data)
    -> Result<(), String> {
    let mut st = ShipStatus::EMPTY;
    if let Some(v) = comps.get("Ionization") {
        st.ionization = Some(stat(v)?);
    }
    if let Some(v) = comps.get("IonizationColorComponent") {
        st.ionization_color = Some(num(&v["color"], "IonizationColorComponent.color")?);
    }
    if let Some(v) = comps.get("IsIonizedComponent") {
        st.is_ionized = Some(v.as_bool().ok_or_else(|| format!("{}: IsIonizedComponent", name))?);
    }
    if let Some(v) = comps.get("ShieldFlash") {
        st.shield_flash = Some(ShieldFlash {
            level: num(&v["level"], "ShieldFlash.level")?,
            since: num(&v["since"], "ShieldFlash.since")?,
        });
    }
    if let Some(v) = comps.get("CloakActiveComponent") {
        st.cloak_active = Some(CloakActive {
            active: v["active"].as_bool().ok_or_else(|| format!("{}: CloakActive.active", name))?,
            held: v.get("held").and_then(|x| x.as_bool()),
            since: v.get("since").and_then(|x| x.as_f64()),
        });
    }
    // CloakComponent / CloakScannerComponent: the ship track's derived
    // capabilities (ShipStatus::cloak / cloak_scanner, set from the genesis
    // components by crate::systems::ship::parse_genesis / insert_status).
    if let Some(v) = comps.get("CloakComponent") {
        // npc_cloak.ts updateNpcCloak acts on a cloaking hull with AI cloak
        // flags (not ported); without them it returns at once.
        if let Some(ship) = comps.get("Ship").and_then(|s| s["id"].as_str()) {
            let flags = &data.game_data["Ship"][ship]["aiFlags"]["cloak"];
            if !data.stage.has_ai2() // ported there (crate::systems::ai2::cloak)
                && flags.as_object().is_some_and(|o| o.values().any(|b| b.as_bool() == Some(true)))
                && v["canCloak"].as_bool() == Some(true) {
                return Err(format!("unsupported in the combat2 stage: {} has AI cloak flags \
                    (NPC cloaking decisions, npc_cloak.ts, are not ported)", name));
            }
        }
    }
    if comps.get("VulnerableToPD").is_some() && comps.get("Ship").is_some() {
        st.vulnerable_to_pd = Some(true);
    }
    if st != ShipStatus::EMPTY {
        // Keep the ship track's capabilities (inserted first).
        let g = w.group_or_insert::<ShipStatus>(idx);
        st.repair = g.repair;
        st.cloak = g.cloak;
        st.cloak_scanner = g.cloak_scanner;
        st.iff = g.iff;
        st.attribution = g.attribution;
        *g = st;
    }
    Ok(())
}
