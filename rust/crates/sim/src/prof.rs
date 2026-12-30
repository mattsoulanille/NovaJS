//! Per-system timing accumulators (feature `systime`). Not world state.

use std::cell::RefCell;
use std::time::Duration;

thread_local! {
    static ACC: RefCell<Vec<(&'static str, Duration, u64)>> = const { RefCell::new(Vec::new()) };
}

pub fn add(name: &'static str, d: Duration) {
    ACC.with(|a| {
        let mut a = a.borrow_mut();
        if let Some(e) = a.iter_mut().find(|e| std::ptr::eq(e.0, name) || e.0 == name) {
            e.1 += d;
            e.2 += 1;
        } else {
            a.push((name, d, 1));
        }
    });
}

/// Takes and clears the accumulated (name, total, calls), in first-seen order.
pub fn take() -> Vec<(&'static str, Duration, u64)> {
    ACC.with(|a| std::mem::take(&mut *a.borrow_mut()))
}
