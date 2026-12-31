//! The TS ECS event layer (nova_ecs world.ts).
//!
//! Two dispatch paths, as in TS:
//!
//! - **Emit** (`world.emit`): the event is appended to a FIFO queue, drained
//!   after the tick's step systems (`flush`): each queued event is handled by
//!   its handler systems in system order, and events emitted while handling
//!   one are appended behind everything already queued. `World::events` holds
//!   the queue, `crate::systems::combat::drain_events` drains it.
//! - **EmitNow** (`world.emitNow`): the event is handled IMMEDIATELY, nested
//!   inside the system (or handler) that emitted it, before the emitter's
//!   next statement; handlers may emit-now further events (nesting) or queue
//!   ones. `crate::systems::combat` has one `now_*` function per such event
//!   (CollisionEvent, DamagedEvent, ProjectileCollisionEvent) that calls its
//!   handlers in system order.
//!
//! Target resolution (world.ts `runEvent`): a target given as a uuid STRING
//! is resolved once, when the event is dispatched; a uuid that names no
//! entity then runs no handler. A target given as an Entity OBJECT runs its
//! handlers even if the entity was deleted meanwhile (DeleteEvent targets the
//! deleted entity, ProjectileCollision/ExplodeEvent the detonated shot), so
//! such events carry a copy of what their handlers read from it.
//!
//! Every queued variant below records which TS event it is, its payload and
//! its target. The queue is always empty between ticks (snapshots are taken
//! between steps).
//!
//! ## Sections (wave 2 ownership)
//!
//! `Event` and the emit-now payloads are divided into per-domain sections:
//! core & combat slice (done), ai, combat remainder, ship state, travel &
//! spawn. **Each track appends variants/payload structs only at the end of
//! its own section** and never reorders or edits another's, so parallel
//! branches merge without conflicts. Nothing depends on variant order (the
//! queue is never snapshotted; handlers match by variant). A new emit-now
//! event gets its payload struct here and its `now_*` dispatcher next to
//! its handlers.

use crate::components::Components;
use crate::data::Damage;
use crate::math::Position;
use crate::world::Uuid;

/// A queued (Emit) event.
#[derive(Clone, Debug)]
pub enum Event {
    // ---- core & combat slice (done; frozen) --------------------------------
    /// TS `ZeroArmorEvent` (ship/death_plugin.ts), emitted by DamageSystem
    /// with the TimeResource as data, targeted at the uuid string. Handler in
    /// the slice: ShipZeroArmorSystem (ProjectileDeathSystem is left out:
    /// nothing in the slice can damage a projectile, see DamageSystem).
    ZeroArmor { target: Uuid, time: f64 },
    /// TS `DeathEvent` (ExplodingFinishedSystem), data the TimeResource,
    /// target the uuid string. Handlers: ExplodingClearedSystem,
    /// ShipExplosionBlastSystem, DeathAISystem.
    Death { target: Uuid, time: f64 },
    /// TS `ProjectileExplodeEvent` (ProjectileExplodeSystem handling a
    /// ProjectileCollisionEvent), targeted at the detonated shot's Entity
    /// object (deleted by then). Handler: ProjectileBlastSystem, which reads
    /// the shot's components: `shot` is the shot as it was deleted.
    ProjectileExplode { shot_uuid: Uuid, shot: Components, other: Uuid },
    /// TS `DeleteEvent` (world.ts onEntityDeleted), targeted at the deleted
    /// Entity object. Handler: TargetRemovedSystem, which returns at once
    /// unless the entity was a ship, decoy, stellar or PD-vulnerable
    /// (`targetable`); only those are queued (the others' handling has no
    /// effect at all, so their queue position is unobservable).
    Delete { uuid: Uuid },
    // ---- ai (NPC / escort / AI-system events) ------------------------------
    /// TS `NpcHulkCapturedEvent` (NpcPlunderBoardSystem, ai2 stage),
    /// targeted at the prize's uuid string; its `captor` is read by nobody.
    /// Handler: NpcHulkCapturedSystem.
    NpcHulkCaptured { prize: Uuid },
    // (append ai variants here)
    // ---- combat remainder (beams, PD, ionization, plunder, ...) -------------
    /// TS `ProjectileExpireEvent` (ProjectileLifespanSystem), targeted at
    /// the expired shot's Entity object (deleted by then). Handler:
    /// ProjectileExplodeSystem, which emits a ProjectileExplodeEvent without
    /// `otherUuid` for a detonate-on-expiry wëap; only those are queued
    /// (for any other shot the handling has no effect at all).
    ProjectileExpire { shot_uuid: Uuid, shot: Components },
    /// TS `ProjectileExplodeEvent` WITHOUT `otherUuid` (a detonation on
    /// expiry), targeted at the shot's Entity object. Handler:
    /// ProjectileBlastSystem (the blast ignores nobody).
    ProjectileExplodeExpired { shot_uuid: Uuid, shot: Components },
    // ---- ship state (outfits, fuel, cargo, ship swap, ...) ------------------
    // (append ship-state variants here)
    // ---- travel & spawn (jump, land, system change, spawner, ...) -----------
    // (append travel & spawn variants here)
    /// TS `PlayerPlunderedEvent` (NpcPlunderBoardSystem), targeted at the
    /// robbed player's uuid string. Handler in the simulation:
    /// MissionPlayerPlunderedSystem; queued only in the missions stage.
    PlayerPlundered { target: Uuid },
    /// TS `NpcAttackStartEvent` (npc_decision.ts `engage`), targeted at the
    /// attacker's uuid string. Handler: ReinforcementAttackCallSystem;
    /// queued only where a reinforcement fleet is staged (encounters).
    NpcAttackStart { attacker: Uuid, target: Uuid },
    /// TS `MissionSystemMoveRequestEvent` (mission_ship_change.ts), queued by
    /// a mission record. Handler: MissionSystemMove. Ahead of StepEvent, so
    /// handled by `player::step`.
    SystemMove { target: Uuid, to: Box<str>, keep_coordinates: bool },
    // ---- player (crate::systems::player::input; append player variants here) --
    /// TS `ShipControlEvent` and `ControlTickEvent`, the pair the first input
    /// that touches a ship's controls in a tick queues, targeted at its uuid
    /// string. Ahead of StepEvent, so handled by `player::step`.
    InputControl { target: Uuid },
    /// TS `ShipControlEvent` queued by ApplyHeldControlEventsSystem, targeted
    /// at the ship's uuid string. (The one its inputs queue runs before
    /// StepEvent: `World::control_ticks`.) Handler: ControlPlayerWeapons.
    ShipControl { target: Uuid },
    /// TS `HeldControlEvent` (HoldControlReleasesSystem), targeted at the
    /// ship's uuid string. Handler: ApplyHeldControlEventsSystem. Queued just
    /// behind StepEvent, so handled before any event of the step.
    HeldControl { target: Uuid, held: crate::systems::player::HeldKeys },
    /// TS `InitiateJumpEvent` (JumpSequenceSystem), targeted at the ship's
    /// uuid string. Handler: JumpFromSystem. (Its `to`: the ship's jump's.)
    InitiateJump { target: Uuid },
    /// TS `LandEvent` (AttemptLandingSystem), targeted at the ship's uuid
    /// string: it lands on `stellar`. Handlers: `player::nav::land`; the
    /// host takes the pilot down.
    Land { target: Uuid, stellar: Uuid, planet: u16 },
    /// TS `AutopilotLandPressEvent` (AutopilotSystem), targeted at the
    /// ship's uuid string. Handler: AttemptLandingSystem.
    AutopilotLandPress { target: Uuid },
    /// TS `AutopilotEndEvent`, targeted at the ship's uuid string. Handler:
    /// AutopilotEndSystem.
    AutopilotEnd { target: Uuid },
    /// TS "OutfitsStateComponent changed" (provide.ts ChangeEvents: the
    /// component set anew), targeted at the ship's uuid string. Handlers: the
    /// providers that work from it (`player::outfits::outfits_changed`).
    OutfitsChanged { target: Uuid },
    /// TS "WeaponsStateComponent changed", which OutfitWeaponProvider's set
    /// makes. Handler: WeaponsComponentProvider.
    WeaponsChanged { target: Uuid },
}

// ==== Emit-now payloads ======================================================
// ---- core & combat slice (done; frozen) ------------------------------------

/// TS `CollisionEvent` data (core/collisions_plugin.ts): `{other,
/// initiator, impact?}`, emitted-now at `target` by CollisionSystem.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Collision {
    pub other: Uuid,
    pub initiator: bool,
    pub impact: Option<crate::math::Vec2>,
}

/// TS `DamagedEvent` data (ship/death_plugin.ts). `scale` (1 when TS leaves
/// it out) and `beam` are set by BeamDamageSystem (combat2) only.
/// `armor_floor`: a plunderer's shots leave a pilot's hull that much armor
/// (0: none; crate::systems::player::plunder::plunder_armor_floor).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Damaged {
    pub damage: Damage,
    pub damager: Uuid,
    pub non_lethal: bool,
    pub scale: f64,
    pub beam: bool,
    pub armor_floor: f64,
}

/// TS `ProjectileCollisionEvent` data: `{otherUuid, position,
/// projectileData}`; its only handler (ProjectileExplodeSystem) reads the
/// shot's own ProjectileData/MovementState, not the position.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProjectileCollision {
    pub other: Uuid,
    pub position: Position,
}

// ---- ai --------------------------------------------------------------------
// (append ai emit-now payloads here)

// ---- combat remainder --------------------------------------------------------
// (append combat-remainder emit-now payloads here)

// ---- ship state --------------------------------------------------------------
// (append ship-state emit-now payloads here)

// ---- travel & spawn ------------------------------------------------------------
// (append travel & spawn emit-now payloads here)
