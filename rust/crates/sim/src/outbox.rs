//! Events for the display (the bridge prototype, crates/bridge): the
//! simulation events TS `registerSimulationBridgeEvent` forwards, which the
//! host's subscriber queues as they are emitted.
//!
//! A room's own (`World::outbox`), and OFF unless its host turns it on: then
//! `tap`, called once per drained event, costs one flag test. Not simulation
//! state: never snapshotted, read by no system. `crate::try_step` takes back
//! what a void tick put here. The host turns it off while it
//! resimulates ticks whose events the display already has (TS
//! `eventsForwardedThrough`).
//!
//! **Captured:** ProjectileExplodeEvent, ProjectileCollisionEvent,
//! ZeroArmorEvent, DeathEvent: all that the benchmark scenes emit. The drain
//! order is their emission order (the queue is FIFO and every one of them is
//! queued; `detonate`'s collision event is heard after the explosion its own
//! handler emits, world.ts `emitNow`). The other forwarded events are not
//! captured; rust/bench/README.md "Bridge" lists them.

use crate::events::Event;
use crate::math::Position;
use crate::world::{Time, Uuid, World};

#[derive(Clone, Copy, Debug)]
pub enum Out {
    ZeroArmor { target: Uuid, time: Time },
    Death { target: Uuid, time: Time },
    /// Both projectile events carry `{otherUuid?, position, projectileData}`.
    Explode { other: Option<Uuid>, position: Position, weapon: u16 },
    Collision { other: Uuid, position: Position, weapon: u16 },
}

#[derive(Clone, Debug, Default)]
pub struct Outbox {
    pub on: bool,
    /// The queued events, each with `time.frame` when it was emitted. The host
    /// empties it.
    pub out: Vec<(u64, Out)>,
}

#[inline(always)]
pub(crate) fn tap(w: &mut World, ev: &Event) {
    if w.outbox.on {
        record(w, ev);
    }
}

#[cold]
#[inline(never)]
fn record(w: &mut World, ev: &Event) {
    let shot = |c: &crate::components::Components| (c.movement.expect("a shot moves").position,
        c.projectile.expect("a shot has a wëap"));
    let time = w.time;
    let frame = time.frame as u64;
    let o = &mut w.outbox.out;
    match ev {
        Event::ZeroArmor { target, .. } => o.push((frame, Out::ZeroArmor { target: *target, time })),
        Event::Death { target, .. } => o.push((frame, Out::Death { target: *target, time })),
        Event::ProjectileExplode { shot: c, other, .. } => {
            let (position, weapon) = shot(c);
            o.push((frame, Out::Explode { other: Some(*other), position, weapon }));
            o.push((frame, Out::Collision { other: *other, position, weapon }));
        }
        Event::ProjectileExplodeExpired { shot: c, .. } => {
            let (position, weapon) = shot(c);
            o.push((frame, Out::Explode { other: None, position, weapon }));
        }
        _ => {}
    }
}
