//! What a tick, or an input applied before it, met that the engine cannot do.
//!
//! Loading refuses what it can see coming (`crate::intake`, `crate::limits`,
//! the parsers). What is left throws in TS as well ("Divide by zero"), or has no
//! number there (an inertialess ship without acceleration whose speed is so
//! small, below 1e-162, that its square is 0: TS's velocity is NaN from then
//! on), or should not happen. None of them may trap: the place that meets it notes it here
//! and goes on with something harmless, and `crate::try_step` gives the world
//! back as it was before the inputs, with the note as its error. A driver that
//! calls `crate::step_raw` looks at `World::fault` itself.
//!
//! A note belongs to its room: `World::fault`, the first since the last whole
//! tick. Most places that can make one have no `World` at hand, so within one
//! call into the engine it waits here; `begin` and `gather` frame each such
//! call (a step, a tick's inputs, a load), and between calls nothing is here.

use crate::world::World;
use std::cell::RefCell;

thread_local! {
    static NOTE: RefCell<Option<String>> = const { RefCell::new(None) };
}

#[cold]
#[inline(never)]
pub(crate) fn note(what: impl FnOnce() -> String) {
    NOTE.with(|n| {
        n.borrow_mut().get_or_insert_with(what);
    })
}

/// The note made since `begin`.
#[inline]
pub(crate) fn take() -> Option<String> {
    NOTE.with(|n| n.borrow_mut().take())
}

/// A call into the engine starts: whatever is here is no business of its.
#[inline]
pub(crate) fn begin() {
    drop(take());
}

/// The call ends: what it met is `w`'s.
#[inline]
pub(crate) fn gather(w: &mut World) {
    if let Some(what) = take() {
        w.fault.get_or_insert(what);
    }
}

/// A fixed-size table is full. (`crate::limits` refuses at load what could
/// come to this.)
#[cold]
#[inline(never)]
pub(crate) fn full(what: &str, max: usize) {
    note(|| format!("unsupported: more than {} {}", max, what));
}

/// TS `Vector.normalize` throws this too.
#[cold]
#[inline(never)]
pub(crate) fn divide_by_zero() {
    note(|| "Divide by zero".into());
}
