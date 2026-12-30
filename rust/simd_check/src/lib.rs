//! `sim::simd_probe` as a wasm module (see check.mjs).
use std::cell::RefCell;

thread_local! {
    static OUT: RefCell<Vec<u64>> = const { RefCell::new(Vec::new()) };
}

/// Runs `n` seeded rounds of suite `suite`; returns how many cases it wrote.
#[no_mangle]
pub extern "C" fn run(seed: u32, suite: u32, n: u32) -> u32 {
    OUT.with(|o| {
        let o = &mut *o.borrow_mut();
        o.clear();
        sim::simd_probe::run(seed, suite, n, o);
        o.len() as u32
    })
}

/// Where the cases are: one u64 each, the kernel's number in the top byte and
/// a hash of what it answered below.
#[no_mangle]
pub extern "C" fn cases() -> *const u64 {
    OUT.with(|o| o.borrow().as_ptr())
}

/// 1 in the build whose kernels are the SIMD ones.
#[no_mangle]
pub extern "C" fn simd() -> u32 {
    cfg!(target_feature = "simd128") as u32
}
