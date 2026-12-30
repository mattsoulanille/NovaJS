//! Collision geometry and detection, ported from nova
//! `core/collisions_plugin.ts`, `core/hull_narrowphase.ts` and the SAT.js
//! 0.9 tests they call. Proven bit-exact against the TS functions by
//! `rust/ts_harness/collision_diff.mjs` (`nova_sim collision <cases.json>`).
//!
//! NOT yet wired into `sim::step_raw` / `SYSTEM_ORDER` (next stage). See
//! rust/README.md "Collision module" for what the wiring needs.
//!
//! Supported hulls: sprite-sheet MultiFrameHulls (`HullShape::Sheet`: ship
//! hitboxes, projectile hurtboxes) and centered-circle CompositeHulls
//! (`HullShape::Circle`: blasts, asteroids, debris), the ship explosion's square polygon
//! (`HullShape::Square`) and the beam rectangle (`HullShape::Beam`,
//! makeBeamHull). Unsupported (not representable, so they cannot silently
//! diverge): circle offsets, `decodeHull` hulls. The TS
//! grid is replaced (strips.rs), its long-diagonal polygon branch, a
//! candidate-pruning shortcut, by the plain box query. An out-of-range or NaN animation
//! frame panics.

pub mod find;
pub mod hull;
pub mod narrow;
pub mod strips;
pub mod swept;
pub mod template;
pub mod types;

pub use find::{Colliders, CollisionEmit, CollisionPair, CollisionScratch, HitboxCollider, HitboxRow,
    HurtboxCollider, HurtboxRow, Motion};
pub use hull::{pose_hull_from_movement, Hull, HullShape, Pose};
pub use template::{AnimFrames, FrameRange, HullData, HullTemplate, Templates};
pub use types::{TypeSet, KNOWN_TYPES};

#[cfg(test)]
mod tests;
