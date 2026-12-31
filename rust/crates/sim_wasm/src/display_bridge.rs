//! Exports of the display bridge (crates/bridge; feature
//! `bridge`). Per presented frame: `bridge_encode()`, then read the message
//! out of linear memory (packages/nova/src/rust_engine/frame_message.ts). And what the room's host asks of the state (sim::lookups).

use super::{code, set_last, with_or};
use bridge::Encoder;
use sim::{data::Data, world::World};
use std::cell::RefCell;

struct State {
    encoder: Encoder,
    /// `[ops ptr, ops len, nums ptr, nums len, shots ptr, shots len, new strings
    /// ptr (pairs of u32: address, byte length), new strings]`.
    out: [u32; 8],
    fresh: Vec<[u32; 2]>,
    /// Their bytes: the reader may take them after `forget_unused` too, which frees strings of the room.
    text: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State { encoder: Encoder::new(), out: [0; 8], fresh: Vec::new(), text: Vec::new() });
}

/// Forget everything sent: the next message holds every entity and string, and says so (the
/// decoder starts over with it, and its frame replaces what the display has). A new bundle does so itself: its strings are
/// others, at addresses the old ones may have had. Events that are not told yet stay.
#[no_mangle]
pub extern "C" fn bridge_reset() {
    forget_sent();
}

pub(crate) fn forget_sent() {
    STATE.with(|s| s.borrow_mut().encoder = Encoder::new());
}

/// What the display has been sent (sim::unused::free).
pub(crate) fn shown() -> Vec<sim::world::Uuid> {
    STATE.with(|s| s.borrow().encoder.shown())
}

/// Collect events for the display (1) or not (0). Of the room loaded now: a new one starts with
/// none.
#[no_mangle]
pub extern "C" fn bridge_events(on: u32) -> u32 {
    code(|e| {
        e.scene.world.outbox.on = on != 0;
        Ok(())
    })
}

/// Collect events, but none of `tick` or before: the display has had those, and a tick that is played again tells them again. What is
/// collected of a tick is dropped when the room is restored to one before it. (Who died is told all the same: `died`.)
#[no_mangle]
pub extern "C" fn bridge_events_after(tick: u32) -> u32 {
    code(|e| {
        let o = &mut e.scene.world.outbox;
        (o.on, o.after) = (true, tick as u64);
        Ok(())
    })
}

/// A text of the state between two ticks, for the host (sim::lookups). After a tick that was refused too, of the last one that
/// was played whole (but the answer takes the place of the refusal in last_str: read that first). null, and why in last_str, if there is none to ask.
fn answer(f: impl FnOnce(&World, &Data) -> Result<String, String>) -> *const u8 {
    let said = with_or(None, |e| super::whole(e).map(|e| f(&e.scene.world, &e.scene.data)));
    match said {
        Some(Ok(text)) => set_last(text.into_bytes()),
        Some(Err(why)) => { super::refused(why); std::ptr::null() }
        None => std::ptr::null(),
    }
}

/// The uuids of who died in the last tick played, wanted events or not.
#[no_mangle]
pub extern "C" fn died() -> *const u8 {
    answer(|w, data| Ok(sim::lookups::uuids(data, &w.outbox.died)))
}

/// The peer ids that the entity with this uuid is stamped with, or `null`.
#[no_mangle]
pub unsafe extern "C" fn stamps_of(ptr: *const u8, len: usize) -> *const u8 {
    let uuid = super::str_arg(ptr, len);
    answer(|w, data| Ok(sim::lookups::stamps_of(w, data, uuid?)))
}

/// The uuids of all that is stamped with one of these peer ids (a JSON list), in no order that says anything.
#[no_mangle]
pub unsafe extern "C" fn stamped_with(ptr: *const u8, len: usize) -> *const u8 {
    let peers = super::str_arg(ptr, len);
    answer(|w, data| sim::lookups::stamped_with(w, data, peers?))
}

/// The entity with this uuid in its wire form, or `null`.
#[no_mangle]
pub unsafe extern "C" fn encoded_entity(ptr: *const u8, len: usize) -> *const u8 {
    let uuid = super::str_arg(ptr, len);
    answer(|w, data| Ok(sim::lookups::encoded_entity(w, data, uuid?)))
}

#[no_mangle]
pub extern "C" fn entity_count() -> u32 {
    with_or(0, |e| sim::lookups::entity_count(&e.scene.world, &e.scene.data) as u32)
}

/// All that the host may ask of the entities, to be kept outside: `[[uuid, stamps, entity or null], ..]`.
#[no_mangle]
pub extern "C" fn answers() -> *const u8 {
    answer(|w, data| Ok(sim::lookups::answers(w, data)))
}

/// The digest in its parts: `{tick, hash, entities, resources}`.
#[no_mangle]
pub extern "C" fn hashes() -> *const u8 {
    answer(|w, data| Ok(sim::lookups::hashes(w, data)))
}

#[no_mangle]
pub extern "C" fn time_now() -> *const u8 {
    answer(|w, data| Ok(sim::lookups::time(w, data)))
}

/// The uuids of what the display has by the messages so far.
#[no_mangle]
pub extern "C" fn displayed() -> *const u8 {
    answer(|_, data| Ok(sim::lookups::uuids(data, &shown())))
}

/// Component names in id order, comma-separated (`last_len` bytes).
#[no_mangle]
pub extern "C" fn bridge_components() -> *const u8 {
    set_last(sim::digest::components::COMPONENTS.join(",").into_bytes())
}

/// Writes the next frame's message; returns `State::out`. 0, and why in last_str: no room is loaded, or the display has been sent so many strings that it
/// must start over (`bridge_reset`). It can find that out as it writes: the events that it had taken out for this message are lost then. (So the display starts
/// over long before, by itself: FrameDecoder.stringsRunOut.) Nothing else takes the events out: while they are collected, somebody has to call this.
#[no_mangle]
pub extern "C" fn bridge_encode() -> *const u32 {
    STATE.with(|s| {
        let s = &mut *s.borrow_mut();
        let full = |e: &Encoder| {
            if e.full() {
                super::refused("the display holds too many strings: bridge_reset".into());
            }
            e.full()
        };
        if full(&s.encoder) || !with_or(false, |e| { s.encoder.encode(&mut e.scene.world, &e.scene.data); true }) || full(&s.encoder) {
            return std::ptr::null();
        }
        s.fresh.clear();
        s.text.clear();
        for &(p, l) in &s.encoder.fresh {
            // SAFETY: strings of the room's `Data`, which nothing has changed since `encode` just above.
            s.text.extend_from_slice(unsafe { std::slice::from_raw_parts(p, l) });
        }
        let mut at = s.text.as_ptr() as usize as u32;
        for &(_, l) in &s.encoder.fresh {
            s.fresh.push([at, l as u32]);
            at += l as u32;
        }
        let w = &s.encoder.wire;
        let shots = &s.encoder.shots;
        s.out = [w.ops.as_ptr() as usize as u32, w.ops.len() as u32, w.nums.as_ptr() as usize as u32, w.nums.len() as u32,
            shots.as_ptr() as usize as u32, shots.len() as u32, s.fresh.as_ptr() as usize as u32, s.fresh.len() as u32];
        s.out.as_ptr()
    })
}
