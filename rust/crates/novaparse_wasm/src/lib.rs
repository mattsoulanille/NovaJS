//! Raw C-ABI wasm exports for the Rust novaparse port (no wasm-bindgen).
//! Host: for each data-fork file, `alloc(len)`, copy the bytes in, then
//! `add_file(path_ptr, path_len, data_ptr, data_len)` (path relative to
//! the data root, e.g. "Nova Files/Nova Data 1.ndat"); then `parse(plugins)`
//! (flags: bit 0 = Plug-ins, bit 1 = skip SpriteSheet) returns the JSON length and `result_ptr()` where it is.

use std::cell::RefCell;

thread_local! {
    static SOURCE: RefCell<novaparse::MemSource> = RefCell::new(novaparse::MemSource::new());
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// 0: there is no room for `len` bytes.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::new();
    if v.try_reserve_exact(len).is_err() {
        return std::ptr::null_mut();
    }
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `path`/`data` must be buffers from `alloc` of the given lengths. 1: one is
/// null (`alloc` had no room), and the file is not added.
#[no_mangle]
pub unsafe extern "C" fn add_file(path: *mut u8, path_len: usize, data: *mut u8, data_len: usize) -> u32 {
    if path.is_null() || data.is_null() {
        for (p, len) in [(path, path_len), (data, data_len)] {
            if !p.is_null() {
                drop(Vec::from_raw_parts(p, 0, len));
            }
        }
        return 1;
    }
    let path = String::from_utf8_lossy(&Vec::from_raw_parts(path, path_len, path_len)).into_owned();
    let data = Vec::from_raw_parts(data, data_len, data_len);
    SOURCE.with(|s| s.borrow_mut().add(&path, data));
    0
}

/// `flags`: bit 0 = load Plug-ins, bit 1 = skip the SpriteSheet records.
#[no_mangle]
pub extern "C" fn parse(flags: u32) -> usize {
    let json = SOURCE.with(|s| match novaparse::parse_dir_with(&*s.borrow(), "", flags & 1 != 0, flags & 2 == 0) {
        Ok(d) => d.to_json().to_string(),
        Err(e) => format!("{{\"__error\":{:?}}}", e),
    });
    RESULT.with(|r| {
        *r.borrow_mut() = json.into_bytes();
        r.borrow().len()
    })
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}
