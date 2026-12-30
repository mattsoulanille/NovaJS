//! Exports of the display bridge prototype (crates/bridge; feature
//! `bridge`). Per presented frame: `bridge_encode()`, then read the message
//! out of linear memory (bench/bridge/worker_side.mjs).

use super::{code, set_last, with_or};
use bridge::Encoder;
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

/// Forget everything sent: the next message holds every entity and string (a
/// decoder that starts over). A new bundle does so itself: its strings are
/// others, at addresses the old ones may have had.
#[no_mangle]
pub extern "C" fn bridge_reset() {
    forget_sent();
    super::ENGINE.with(|e| if let Some(e) = e.borrow_mut().as_mut() { e.scene.world.outbox.out.clear() });
}

pub(crate) fn forget_sent() {
    STATE.with(|s| s.borrow_mut().encoder = Encoder::new());
}

/// What the display has been sent (sim::unused::free).
pub(crate) fn shown() -> Vec<sim::world::Uuid> {
    STATE.with(|s| s.borrow().encoder.shown())
}

/// Collect events for the display (1) or not (0: while resimulating ticks
/// whose events it already has). Of the room loaded now: a new one starts with
/// none.
#[no_mangle]
pub extern "C" fn bridge_events(on: u32) -> u32 {
    code(|e| {
        e.scene.world.outbox.on = on != 0;
        Ok(())
    })
}

/// Component names in id order, comma-separated (`last_len` bytes).
#[no_mangle]
pub extern "C" fn bridge_components() -> *const u8 {
    set_last(sim::digest::components::COMPONENTS.join(",").into_bytes())
}

/// Writes the next frame's message; returns `State::out`. 0, and why in last_str: no room is loaded, or the display has been sent so many strings that it
/// must start over (`bridge_reset`, and a new decoder).
#[no_mangle]
pub extern "C" fn bridge_encode() -> *const u32 {
    STATE.with(|s| {
        let s = &mut *s.borrow_mut();
        let full = |e: &Encoder| {
            if e.full() {
                super::refused("the display holds too many strings: bridge_reset, and a new decoder".into());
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
