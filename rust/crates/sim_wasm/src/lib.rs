//! Raw C-ABI wasm exports for the slice (no wasm-bindgen: fewer deps, and the
//! boundary cost is explicit). One global engine instance.
//!
//! Protocol (all pointers are into wasm linear memory):
//!   alloc(len) -> ptr; dealloc(ptr, len)
//!   load_bundle(ptr, len) -> 0 ok / 1 error (error text via last_str)
//!   load_tables(ptr, len) -> 0 / 1     the game's tables of a text that has them alone and its `dataId`
//!                                      (sim::scene::load_tables): the current ones from now on
//!   load_room(ptr, len) -> 0 / 1       a room on the current tables, of a text that has all else and the same `dataId`,
//!                                      in place of the one that runs. A bundle by itself neither uses nor changes the
//!                                      current tables, and what is refused leaves them and the room as they were
//!   (feature derive_hulls only:)
//!   add_data_file(path_ptr, path_len, data_ptr, data_len) -> 0 / 1   one game data file
//!                                      (both buffers from alloc; ownership passes
//!                                      to wasm), path relative to the data root
//!   load_bundle_derive_hulls(ptr, len, plugins) -> 0 / 1   a bundle without
//!                                      hulls.spriteSheets: the hull templates are
//!                                      derived from the added data files (scene_hulls)
//!   load_tables_derive_hulls(ptr, len, plugins) -> 0 / 1   load_tables, likewise
//!   load_inputs(ptr, len) -> 0 / 1     recorded InputLog (parity runs)
//!   input_buffer() -> ptr              4 bytes per input ship per tick:
//!                                      [turn i8, flags u8 (1=thrust, 2=primary, 4=secondary), target i16 LE (-1 = none)]
//!   apply_input_buffer()               apply the buffer's inputs (before step)
//!   apply_recorded(tick) -> 0 / 1      apply recorded inputs for tick (1-based), players' records included
//!   apply_player_records(t) -> 0 / 1   only the loaded log's player records of frame t (0-based),
//!                                      after apply_input_buffer
//!                                      1: this peer cannot go on with the tick: its bundle lacks a ship
//!                                      that an input brings, or the room was set to what the engine
//!                                      cannot follow. None of the call is applied
//!   check_player_records(t) -> 0 / 1   whether they would say so, changing nothing: asked before
//!                                      apply_input_buffer, the state stays as it was
//!   set_records(ptr, len) -> 0 / 1     the next tick's player records, a JSON list, in the place of the log's (a room that is played live: no
//!                                      load_inputs needed)
//!   apply_as_ts() -> 0 / 1             applies them, or changes nothing: 1 also where an input is to be dropped that TypeScript takes,
//!                                      or that nobody knows it to drop (`alone`)
//!   dropped_count() -> u32             how many inputs the last apply_recorded or apply_player_records
//!                                      dropped, as every peer does (the call returned 0, and the room goes on)
//!   dropped() -> ptr, last_len()       them, as JSON: [{tick, peer, seq, input, kind, uuid, because_of, why, alone}]
//!                                      (sim::systems::player::input::Dropped). Not what TS only passes over: a removeEntity of what
//!                                      is not its sender's, and what only the relay may set
//!   step() -> 0 / 1                    one tick, done whole or not at all (sim::try_step).
//!                                      1: it, or its inputs, met something the engine cannot
//!                                      do; the world is as it was before those inputs
//!   snapshot(slot) / restore(slot) -> 0 / 1   slot in 0..SLOTS (512: the benchmark's
//!                                      rollback ring alone is 360 slots). Not between a
//!                                      tick's inputs and its step: snapshot is refused there
//!   forget_unused(slot) -> 0 / 1       frees what only earlier states and inputs name: names, peers, missions,
//!                                      read records and entrants. Nothing before the snapshot
//!                                      in `slot` is restored any more. The caller must not name a frame before the relay is done
//!                                      with every tick before it: a record that still comes for one is never applied here, and
//!                                      nobody says so (load_inputs takes such a log, for it may have the ticks that were played), so
//!                                      this room would not be the others' from then on. Older snapshots are emptied, and those that inputs made which are
//!                                      not in the log any more: from before a restore to an earlier state, or of a log that another
//!                                      replaced. An emptied one is refused.
//!                                      Whether this was called or not, restore and forget_unused refuse a snapshot from
//!                                      after the first tick whose records a later load_inputs changed, also if yet another
//!                                      log changes them back. That tick's own, from before its inputs, stays good
//!                                      Not to call it costs memory; when it is called shows nowhere.
//!                                      (A log loaded later still starts at the bundle: the entrants are counted from there)
//!   in_use() -> ptr, last_len()        how many rows of each table are in use
//!   (feature bridge only: display_bridge.rs, for the display and the room's host)
//!   bridge_encode() -> ptr             what the display has to hear since the last call, as 8 u32: addresses and lengths of ops, nums, shots and
//!                                      new strings (crates/bridge; read by packages/nova/src/rust_engine/frame_message.ts and frame_decoder.ts)
//!   bridge_components() -> ptr, last_len()   the components' names, by the numbers in it
//!   bridge_reset()                     nothing was told: the next message has everything and says so. Events that wait stay
//!   bridge_events_after(tick) -> 0 / 1 collect events, but none of that tick or before; restore drops what waits of later ticks than its own
//!   bridge_events(on) -> 0 / 1         collect them or not
//!   died() -> ptr, last_len()          who died in the last tick, each time it is played: JSON, a list of uuids
//!   stamps_of(ptr, len), stamped_with(ptr, len), encoded_entity(ptr, len), entity_count(), hashes(), time_now(), displayed(), answers()
//!                                      what the host asks of the state between two ticks (sim::lookups), as JSON; also after a refused one
//!   (feature raw_step only, for benchmarks:)
//!   raw_steps(on), step_raw() -> 0 / 1 the bare step: a void tick stays half done
//!
//! The way back is the snapshot or restore the caller made since the last step, as
//! a rollback loop does every tick; only for a caller that made none does the
//! engine take a snapshot of its own, before the first input.
//!   display_state() -> ptr             f64s: [n, then per entity: uuidKey, kind, x, y, rotation]
//!   display_len() -> f64 count
//!   trace_line(tick) -> ptr, last_len() -> bytes   (parity only)
//!   digest() -> u32                    the whole-state digest (TS hashSimulationState().hash); like digest_line,
//!                                      not between a tick's inputs and its step
//!   digest_line(tick) -> ptr, last_len()   the digest with per-entity/resource hashes (parity)
//!   state_hash() -> u64                a hash of everything a snapshot holds (sim::state; rollback checks)
//!   state_text() -> ptr, last_len()    what it hashes
//!   state_by_name() -> ptr, last_len() the same with every name in place of its number: alike in all rooms that are
//!   state_difference(ptr, len) -> i32  1: the first field unlike state_text() of a straight run is in last_str
//!   check_lists() -> i32               World::check_lists; 1: what is wrong is in last_str
//!   list_forms() -> ptr, last_len()    a line a list there is: entity, list, 1 if in a pool, 0 if inline (tabs)
//!   last_str() -> ptr, last_len()
//!
//! Nothing here traps on what a caller passes, but for pointers it does not own.
//! What cannot be done (no bundle or inputs loaded, an empty slot, a refused
//! bundle, log or tick's inputs, a void tick) changes nothing, returns 1 (a pointer or a count:
//! 0) and leaves the reason in last_str. alloc returns 0 if there is no room.
//!
//! # What leaves the engine as an address
//! Everything that a caller is given to read or to write into, whose bytes they are, and up to which call they are there. A length comes with
//! each: `last_len()`, `display_len()`, or it lies beside the address.
//!
//! | From | What lies there | Whose it is | Good until |
//! |---|---|---|---|
//! | `alloc` | nothing yet | the caller's | their `dealloc`, with the same length; `add_data_file` takes both of its own over |
//! | `last_str` | why a call was refused, or a text of the next row | `LAST` | the next call that is refused or gives such a text |
//! | `trace_line`, `digest_line`, `state_text`, `state_by_name`, `in_use`, `list_forms`, `dropped`, `bridge_components`, `died`, `stamps_of`, `stamped_with`, `encoded_entity`, `answers`, `hashes`, `time_now`, `displayed` | the text, made whole by the call (names of the room are copied into it) | `LAST` | as above |
//! | `input_buffer` | 4 bytes an input ship, for the caller to write | `Engine::input_buf` | the next room (`load_bundle`, `load_room`, and those that derive the hulls) that is taken; it never grows |
//! | `display_state` | f64s, numbers only: no name | `Engine::display` | the next `display_state`, or room that is taken |
//! | `bridge_encode` | 8 u32: four addresses with their lengths | `display_bridge::State::out` | the next `bridge_encode`; it lies at one place for good |
//! | its ops, nums, shots | numbers: ids of strings, never an address | the `Encoder` | the next `bridge_encode` or `bridge_reset`, or room that is taken |
//! | its new strings: pairs of address and length, and the bytes at them | COPIES of the strings that this message is the first to use | `State::fresh`, `State::text` | the next `bridge_encode`: a load, `bridge_reset` or `forget_unused` leaves them |
//!
//! No other export returns an address; events, names, booty and uuids go as ids of such strings, snapshots and restores by slot. What a caller passes in is read within
//! the call: nothing keeps it. **ANY call may grow the memory, and then every view of `memory.buffer` that was made before is void**, though
//! the addresses are not: make the view after the last call before the read. (ts_harness/wasm_engine.mjs and frame_message.ts do so for each read. And 0 is no
//! address: they ask.)
//!
//! **Inside, one thing remembers addresses from call to call:** the encoder's `Interner` (crates/bridge) knows a string by where it lies, and reads the new ones when all is
//! encoded, in the same `bridge_encode`. That is right as long as:
//! 1. each string is the program's own or lies in the room's `Data`: `digest::Sink`'s lifetime has the compiler refuse any other, one of the World among them, and `Wire::known`
//!    does so for what the bridge writes without a `Sink` (uuids, names, wëaps of shots and events). One that is made for the message goes through `Sink::str_parts`, and the
//!    encoder keeps it, as it does the beginnings of the uuids that the room gives (`Wire::prefixes`);
//! 2. no string of `Data` moves or goes without `Data::freed` changing, whereupon the encoder starts anew. A `String` in a list stays where it is when the list grows. Rows of the tables
//!    go in `unused::free` and `Data::forget_after`, which count, and so does it for the rows that it cuts of `weapon_state_statics` and `animations` (a row of `peer_kinds` goes only with
//!    one of the peers);
//! 3. another room is another encoder (`install`).
//!
//! What would see it if not: a build with debug assertions compares each string that is met again with what it was sent as; `bridge_told` under AddressSanitizer
//! reads natively what is read here (bench/README.md, "Bridge"); ts_harness/display_texts.mjs compares the texts at the far end with TS's.

use sim::inputs::{InputLog, ShipInput};
use sim::scene::Scene;
use sim::tables::GameTables;
use sim::systems::player::input::Dropped;
use sim::world::Uuid;
use std::cell::RefCell;
use std::sync::Arc;

#[cfg(feature = "bridge")]
mod display_bridge;

struct Engine {
    scene: Scene,
    log: Option<InputLog>,
    input_buf: Vec<u8>,
    input_frame: Vec<ShipInput>,
    ships: Vec<Uuid>,
    snaps: Vec<Option<sim::snapshot::Snapshot>>,
    taken: Vec<Taken>,
    /// Bytes of the last snapshot, for the next one's room.
    size: usize,
    /// `Taken::stale`, of the world as it is, or as it was before this tick's inputs if some are applied.
    stale: bool,
    /// Another log has others for this tick than those applied. (They are gone with a void step.)
    stale_inputs: bool,
    /// The bundle's own frame: the log's first tick.
    began: f64,
    /// Where the world before this tick's inputs is kept.
    before: Before,
    own: Option<sim::snapshot::Snapshot>,
    /// Inputs were applied since: the world is not `before` any more.
    applied: bool,
    dropped: Vec<Dropped>,
    #[cfg(feature = "raw_step")]
    raw: bool,
    display: Vec<f64>,
}

/// Of a snapshot: whether the room may still go back to it.
#[derive(Clone, Copy, Default)]
struct Taken {
    /// `time.frame`.
    at: f64,
    /// The room went back to before it since, and on another way.
    aside: bool,
    /// It was made with inputs that `load_inputs` has since put others for. (For good: a later log may have them again, but
    /// what was read from them then is another's.)
    stale: bool,
}

#[derive(Clone, Copy)]
enum Before {
    Nowhere,
    /// The caller's snapshot.
    Slot(usize),
    /// The engine's own.
    Own,
}

impl Engine {
    /// Before anything of a tick: there is a way back.
    fn keep(&mut self) {
        #[cfg(feature = "raw_step")]
        if self.raw {
            return;
        }
        if matches!(self.before, Before::Nowhere) {
            self.scene.world.snapshot_in(&mut self.own, &mut self.size);
            self.before = Before::Own;
        }
    }
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
    #[cfg(feature = "derive_hulls")]
    static DATA_FILES: RefCell<novaparse::MemSource> = RefCell::new(novaparse::MemSource::new());
    /// The current tables: a room holds those that it was loaded with, whatever comes here after them.
    static TABLES: RefCell<Option<Arc<GameTables>>> = const { RefCell::new(None) };
    static LAST: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_last(bytes: Vec<u8>) -> *const u8 {
    LAST.with(|l| {
        *l.borrow_mut() = bytes;
        l.borrow().as_ptr()
    })
}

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

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return; // (alloc had no room)
    }
    drop(Vec::from_raw_parts(ptr, 0, len));
}

unsafe fn str_arg<'a>(ptr: *const u8, len: usize) -> Result<&'a str, String> {
    if ptr.is_null() {
        return Err("a null pointer (alloc had no room)".into());
    }
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).map_err(|e| e.to_string())
}

const SLOTS: usize = 512;

#[no_mangle]
pub unsafe extern "C" fn load_bundle(ptr: *const u8, len: usize) -> u32 {
    install(str_arg(ptr, len).and_then(sim::scene::load_bundle))
}

/// Makes the game's tables of the text the current ones.
#[no_mangle]
pub unsafe extern "C" fn load_tables(ptr: *const u8, len: usize) -> u32 {
    make_current(str_arg(ptr, len).and_then(sim::scene::load_tables))
}

#[cfg(feature = "derive_hulls")]
#[no_mangle]
pub unsafe extern "C" fn load_tables_derive_hulls(ptr: *const u8, len: usize, plugins: u32) -> u32 {
    make_current(str_arg(ptr, len)
        .and_then(|text| DATA_FILES.with(|s| scene_hulls::load_tables(text, &*s.borrow(), "", plugins != 0))))
}

fn make_current(tables: Result<Arc<GameTables>, String>) -> u32 {
    match tables {
        Ok(tables) => {
            TABLES.with(|t| *t.borrow_mut() = Some(tables));
            0
        }
        Err(why) => refused(why),
    }
}

/// A room on the current tables, in place of the one that runs.
#[no_mangle]
pub unsafe extern "C" fn load_room(ptr: *const u8, len: usize) -> u32 {
    let tables = TABLES.with(|t| t.borrow().clone());
    install(str_arg(ptr, len).and_then(|text| {
        sim::scene::load_room(text, &tables.ok_or("no tables loaded")?)
    }))
}

/// # Safety
/// `path`/`data` must be buffers from `alloc` of the given lengths; wasm
/// takes ownership of both.
#[cfg(feature = "derive_hulls")]
#[no_mangle]
pub unsafe extern "C" fn add_data_file(path: *mut u8, path_len: usize, data: *mut u8, data_len: usize) -> u32 {
    if path.is_null() || data.is_null() {
        dealloc(path, path_len);
        dealloc(data, data_len);
        return refused("a null pointer (alloc had no room)".into());
    }
    let path = String::from_utf8_lossy(&Vec::from_raw_parts(path, path_len, path_len)).into_owned();
    let data = Vec::from_raw_parts(data, data_len, data_len);
    DATA_FILES.with(|s| s.borrow_mut().add(&path, data));
    0
}

#[cfg(feature = "derive_hulls")]
#[no_mangle]
pub unsafe extern "C" fn load_bundle_derive_hulls(ptr: *const u8, len: usize, plugins: u32) -> u32 {
    install(str_arg(ptr, len)
        .and_then(|text| DATA_FILES.with(|s| scene_hulls::load_bundle(text, &*s.borrow(), "", plugins != 0))))
}

fn install(scene: Result<Scene, String>) -> u32 {
    match scene.and_then(|s| {
        sim::check_system_order(&s.system_order)?;
        Ok(s)
    }) {
        Ok(scene) => {
            // Input ships: every genesis entity but the NPCs (ai stage) and
            // the players' ships (player stage: fed by records), in
            // genesis order (matches the recorded logs, whose `ships` list
            // is the scene's ship list; the scene's NPCs follow its ships
            // and take no input).
            let w = &scene.world;
            let ships: Vec<Uuid> = (0..scene.data.genesis_names.len() as u32).map(Uuid::Genesis)
                .filter(|&u| w.get(u).is_none_or(|e| e.c.player.is_none() && w.parts(&e.c).is_none_or(|p| p.npc.is_none())))
                .collect();
            let (n, began) = (ships.len(), scene.world.time.frame);
            #[cfg(feature = "bridge")]
            display_bridge::forget_sent();
            // (For the first snapshot: the room before is the best guess there is. It is one slot that may get too much.)
            let size = ENGINE.with(|e| e.borrow().as_ref().map_or(0, |e| e.size));
            ENGINE.with(|e| *e.borrow_mut() = Some(Engine {
                scene, log: None, input_buf: vec![0; n * 4], input_frame: vec![ShipInput::default(); n],
                ships, began, snaps: (0..SLOTS).map(|_| None).collect(), taken: vec![Taken::default(); SLOTS], size, stale: false, stale_inputs: false,
                before: Before::Nowhere, own: None, applied: false, dropped: Vec::new(),
                #[cfg(feature = "raw_step")]
                raw: false,
                display: Vec::new(),
            }));
            0
        }
        Err(msg) => refused(msg),
    }
}

#[cold]
fn refused(why: String) -> u32 {
    set_last(why.into_bytes());
    1
}

/// `f` on the engine; `none`, with a word, if no bundle is loaded.
fn with_or<R>(none: R, f: impl FnOnce(&mut Engine) -> R) -> R {
    ENGINE.with(|e| match e.borrow_mut().as_mut() {
        Some(e) => f(e),
        None => {
            refused("no bundle loaded".into());
            none
        }
    })
}

/// The engine, unless its world is half a tick: its events are nobody's yet, and TS has no such state to compare.
fn whole(e: &Engine) -> Option<&Engine> {
    if e.applied {
        refused("a digest between a tick's inputs and its step".into());
        return None;
    }
    Some(e)
}

/// 0, or 1 and the reason in `last_str`.
fn code(f: impl FnOnce(&mut Engine) -> Result<(), String>) -> u32 {
    with_or(1, |e| f(e).map_or_else(refused, |_| 0))
}

#[no_mangle]
pub unsafe extern "C" fn load_inputs(ptr: *const u8, len: usize) -> u32 {
    let text = str_arg(ptr, len);
    code(|e| {
        let new = InputLog::from_json(text?, &mut e.scene.data)?;
        if let Some(tick) = e.log.take().unwrap_or_default().parts_from(&new) {
            let parts = e.began + tick as f64;
            // (The state at the frame of that tick is from before its inputs; the world may be half a tick further.)
            e.taken.iter_mut().for_each(|t| t.stale |= t.at > parts);
            let at = e.scene.world.time.frame;
            e.stale |= at > parts;
            e.stale_inputs |= e.applied && at == parts;
        }
        e.log = Some(new);
        e.dropped.clear();
        Ok(())
    })
}

#[no_mangle]
pub extern "C" fn input_buffer() -> *mut u8 {
    with_or(std::ptr::null_mut(), |e| e.input_buf.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn apply_input_buffer() -> u32 {
    code(|e| {
        for (i, chunk) in e.input_buf.chunks_exact(4).enumerate() {
            e.input_frame[i] = ShipInput {
                turn: chunk[0] as i8,
                thrust: (chunk[1] & 1) as i8,
                primary: chunk[1] & 2 != 0,
                secondary: chunk[1] & 4 != 0,
                target: i16::from_le_bytes([chunk[2], chunk[3]]),
            };
        }
        e.keep();
        e.applied = true;
        sim::inputs::apply_inputs(&mut e.scene.world, &e.ships, &e.input_frame);
        Ok(())
    })
}

#[no_mangle]
pub extern "C" fn apply_recorded(tick: u32) -> u32 {
    code(|e| {
        e.log.as_ref().ok_or("no inputs loaded")?;
        let t = tick.checked_sub(1).ok_or("ticks count from 1")?;
        e.keep();
        let log = e.log.as_ref().ok_or("no inputs loaded")?;
        e.dropped.clear();
        e.dropped = log.apply(&mut e.scene.world, &e.scene.data, t as usize)?;
        e.applied = true;
        Ok(())
    })
}

/// The players' records of the loaded log for frame `t` (0-based), after
/// `apply_input_buffer` and before `step`.
#[no_mangle]
pub extern "C" fn apply_player_records(t: u32) -> u32 {
    code(|e| {
        e.log.as_ref().ok_or("no inputs loaded")?;
        e.keep();
        let log = e.log.as_ref().ok_or("no inputs loaded")?;
        e.dropped.clear();
        e.dropped = log.apply_records(&mut e.scene.world, &e.scene.data, t as usize)?;
        e.applied = true;
        Ok(())
    })
}

/// The players' records of the next tick, a JSON list, in the place of what the log has for it. Each names it as its `tick`, counted
/// from the room's start as in a log. Only of the next: so whatever was made with the old ones lies on a way that the room has left, and no
/// snapshot that `restore` or `forget_unused` still take was.
#[no_mangle]
pub unsafe extern "C" fn set_records(ptr: *const u8, len: usize) -> u32 {
    let text = str_arg(ptr, len);
    code(|e| {
        if e.applied {
            return Err("records between a tick's inputs and its step".into());
        }
        let t = (e.scene.world.time.frame - e.began) as usize;
        e.log.get_or_insert_default().set_tick(text?, t, &mut e.scene.data)
    })
}

/// Applies the next tick's records as TypeScript does, or not at all: 1 also if an input has to be dropped that TypeScript
/// takes, or that nobody knows it to drop (`Dropped::alone`). The world is as it was before them then. (Those that TypeScript drops too are in `dropped`.)
#[no_mangle]
pub extern "C" fn apply_as_ts() -> u32 {
    code(|e| {
        if e.applied {
            return Err("a tick's inputs were applied already".into());
        }
        e.keep();
        let t = (e.scene.world.time.frame - e.began) as usize;
        let events = e.scene.world.outbox.out.len();
        e.dropped.clear();
        let Some(log) = e.log.as_ref() else { return Ok(()) };
        let dropped = log.apply_records(&mut e.scene.world, &e.scene.data, t)?;
        if let Some(d) = dropped.iter().find(|d| d.alone) {
            let before = match e.before {
                Before::Slot(s) => e.snaps[s].as_ref(),
                Before::Own => e.own.as_ref(),
                Before::Nowhere => None,
            }.ok_or("no way back (raw_steps)")?;
            e.scene.world.restore_from(before);
            e.scene.world.outbox.out.truncate(events);
            return Err(format!("{}: {}", d.kind, d.why));
        }
        e.dropped = dropped;
        e.applied = true;
        Ok(())
    })
}

/// How many inputs the last call that applied records dropped.
#[no_mangle]
pub extern "C" fn dropped_count() -> u32 {
    with_or(0, |e| e.dropped.len() as u32)
}

/// Which, and why.
#[no_mangle]
pub extern "C" fn dropped() -> *const u8 {
    match with_or(None, |e| Some(sim::systems::player::input::to_json(&e.dropped))) {
        Some(text) => set_last(text.into_bytes()),
        None => std::ptr::null(),
    }
}

/// Whether `apply_player_records(t)` would return 1, before
/// `apply_input_buffer`: nothing is applied.
#[no_mangle]
pub extern "C" fn check_player_records(t: u32) -> u32 {
    code(|e| e.log.as_ref().ok_or("no inputs loaded")?.check(t as usize))
}

/// One tick of the room (`sim::try_step`).
#[no_mangle]
pub extern "C" fn step() -> u32 {
    code(|e| {
        e.keep();
        let before = match e.before {
            Before::Slot(s) => e.snaps[s].as_ref(),
            Before::Own => e.own.as_ref(),
            Before::Nowhere => None,
        }.ok_or("no way back (raw_steps)")?;
        e.applied = false;
        let stale = std::mem::take(&mut e.stale_inputs);
        // (Void: the world is `before`, which stays where it is.)
        sim::try_step(&mut e.scene.world, &e.scene.data, before)?;
        e.stale |= stale;
        e.before = Before::Nowhere;
        Ok(())
    })
}

/// From here on nothing keeps a way back: `step_raw`, not `step`. (Not between
/// a tick's inputs and its step: there would be none to go back to.)
#[cfg(feature = "raw_step")]
#[no_mangle]
pub extern "C" fn raw_steps(on: u32) -> u32 {
    code(|e| {
        if e.applied {
            return Err("raw_steps between a tick's inputs and its step".into());
        }
        (e.raw, e.before) = (on != 0, Before::Nowhere);
        Ok(())
    })
}

/// `sim::step_raw`. 1: the tick is void, and half done.
#[cfg(feature = "raw_step")]
#[no_mangle]
pub extern "C" fn step_raw() -> u32 {
    code(|e| {
        (e.applied, e.before) = (false, Before::Nowhere);
        e.stale |= std::mem::take(&mut e.stale_inputs);
        sim::step_raw(&mut e.scene.world, &e.scene.data);
        e.scene.world.fault.take().map_or(Ok(()), Err)
    })
}

#[no_mangle]
pub extern "C" fn snapshot(slot: u32) -> u32 {
    code(|e| {
        if e.applied {
            return Err("a snapshot between a tick's inputs and its step".into());
        }
        let slot = slot as usize;
        e.scene.world.snapshot_in(e.snaps.get_mut(slot).ok_or("no such snapshot slot")?, &mut e.size);
        e.taken[slot] = Taken { at: e.scene.world.time.frame, aside: false, stale: e.stale };
        e.before = Before::Slot(slot);
        Ok(())
    })
}

const OTHER_LOG: &str = "this snapshot was made with inputs of a log that was replaced since";

#[no_mangle]
pub extern "C" fn restore(slot: u32) -> u32 {
    code(|e| {
        let slot = slot as usize;
        let snap = e.snaps.get(slot).and_then(|s| s.as_ref()).ok_or("empty snapshot slot")?;
        let Taken { at, aside, stale } = e.taken[slot];
        if stale {
            return Err(OTHER_LOG.into());
        }
        e.scene.world.restore_from(snap);
        e.scene.world.outbox.back_to(e.scene.world.time.frame as u64);
        // (What comes next is about as long as this one, not as the last of the way that was left.)
        e.size = snap.len();
        (e.before, e.applied, e.stale, e.stale_inputs) = (Before::Slot(slot), false, false, false);
        for (k, s) in e.taken.iter_mut().enumerate() {
            // (Back on a way left before: what the others were made from, this one was not.)
            s.aside |= k != slot && (aside || s.at > at);
        }
        e.taken[slot].aside = false;
        Ok(())
    })
}

/// The caller goes back no further than to `slot`, and applies nothing for an earlier frame: frees the numbers that only
/// earlier states, inputs and snapshots name (sim::unused).
#[no_mangle]
pub extern "C" fn forget_unused(slot: u32) -> u32 {
    code(|e| {
        if e.applied {
            return Err("forget_unused between a tick's inputs and its step".into());
        }
        let slot = slot as usize;
        let snap = e.snaps.get(slot).and_then(|s| s.as_ref()).ok_or("empty snapshot slot")?;
        let Taken { at, aside, stale } = e.taken[slot];
        if stale {
            return Err(OTHER_LOG.into());
        }
        if aside {
            return Err("the room went back to before this snapshot since".into());
        }
        // (A room without records keeps no log, and nothing is named by one.)
        let mut none = InputLog::default();
        let log = e.log.as_mut().unwrap_or(&mut none);
        let w = &e.scene.world;
        let mut oldest = sim::world::World::new(w.time, w.fixed_delta_ms, w.rng, 0, 0);
        oldest.restore_from(snap);
        #[cfg(feature = "bridge")]
        let shown = display_bridge::shown();
        #[cfg(not(feature = "bridge"))]
        let shown = ();
        sim::unused::free(&mut e.scene.data, log, (at - e.began) as usize, &oldest, &e.scene.world, &shown);
        for (k, s) in e.snaps.iter_mut().enumerate() {
            // (Those left were made of `snap` and of inputs that are in the log.)
            let t = e.taken[k];
            if k != slot && (t.aside || t.at < at || t.stale) {
                *s = None;
            }
        }
        // (The way back of the tick to come is `snap`, or taken when it comes.)
        (e.before, e.own) = (Before::Nowhere, None);
        Ok(())
    })
}

/// How many rows each of the tables has in use: a line a table (tabs).
#[no_mangle]
pub extern "C" fn in_use() -> *const u8 {
    match with_or(None, |e| Some(e.scene.data.in_use())) {
        Some(t) => set_last(t.iter().map(|(what, n)| format!("{}\t{}\n", what, n)).collect::<String>().into_bytes()),
        None => std::ptr::null(),
    }
}

/// What a display needs per entity: a stable key, kind, position, rotation.
#[no_mangle]
pub extern "C" fn display_state() -> *const f64 {
    with_or(std::ptr::null(), |e| {
        let w = &e.scene.world;
        e.display.clear();
        e.display.push(w.live().count() as f64);
        for ent in w.live() {
            let key = match ent.uuid.kind() {
                sim::world::UuidKind::Genesis(i) => -(i as f64) - 1.0,
                sim::world::UuidKind::Named(i) => -(i as f64) - 1.0 - (1u64 << 32) as f64,
                sim::world::UuidKind::Minted { n, .. } => n as f64,
            };
            let (x, y, r) = ent.c.movement.map(|m| (m.position.x(), m.position.y(), m.rotation.angle))
                .unwrap_or((0.0, 0.0, 0.0));
            e.display.extend_from_slice(&[key, ent.c.kind as u8 as f64, x, y, r]);
        }
        e.display.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn display_len() -> u32 {
    with_or(0, |e| e.display.len() as u32)
}

#[no_mangle]
pub extern "C" fn trace_line(tick: u32) -> *const u8 {
    match with_or(None, |e| Some(sim::trace::trace_line(&e.scene.world, &e.scene.data, tick as u64))) {
        Some(line) => set_last(line.into_bytes()),
        None => std::ptr::null(),
    }
}

/// TS `hashSimulationState(world).hash` (sim::digest), as a u32.
#[no_mangle]
pub extern "C" fn digest() -> u32 {
    with_or(0, |e| whole(e).map_or(0, |e| sim::digest::digest(&e.scene.world, &e.scene.data)))
}

/// `sim::systems::combat::near_check::COUNTS`, number `k`; 0 past the last.
#[cfg(feature = "near_check")]
#[no_mangle]
pub extern "C" fn near_check(k: u32) -> f64 {
    sim::systems::combat::near_check::COUNTS.with(|n| n.get().get(k as usize).map_or(0.0, |&n| n as f64))
}

#[no_mangle]
pub extern "C" fn digest_line(tick: u32) -> *const u8 {
    match with_or(None, |e| whole(e).map(|e| sim::digest::digest_line(&e.scene.world, &e.scene.data, tick as u64))) {
        Some(line) => set_last(line.into_bytes()),
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn state_hash() -> u64 {
    with_or(0, |e| sim::state::hash(&e.scene.world))
}

#[no_mangle]
pub extern "C" fn state_text() -> *const u8 {
    match with_or(None, |e| Some(sim::state::text(&e.scene.world))) {
        Some(text) => set_last(text.into_bytes()),
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn state_by_name() -> *const u8 {
    match with_or(None, |e| Some(sim::state::ByName::default().text(&e.scene.world, &e.scene.data))) {
        Some(text) => set_last(text.into_bytes()),
        None => std::ptr::null(),
    }
}

/// # Safety
/// `ptr` and `len` as for `load_bundle`.
#[no_mangle]
pub unsafe extern "C" fn state_difference(ptr: *const u8, len: usize) -> i32 {
    let want = match str_arg(ptr, len) {
        Ok(want) => want,
        Err(why) => return refused(why) as i32,
    };
    match with_or(None, |e| sim::state::first_difference(want, &sim::state::text(&e.scene.world))) {
        Some(said) => {
            set_last(said.into_bytes());
            1
        }
        None => 0,
    }
}

/// Whether each list in the pools has exactly one owner (`World::check_lists`).
#[no_mangle]
pub extern "C" fn check_lists() -> i32 {
    match with_or(Ok(()), |e| e.scene.world.check_lists()) {
        Ok(()) => 0,
        Err(e) => {
            set_last(e.into_bytes());
            1
        }
    }
}

/// Which lists are in the pools (World::each_list), to see whether one crosses in a rollback.
#[no_mangle]
pub extern "C" fn list_forms() -> *const u8 {
    match with_or(None, |e| {
        let mut out = String::new();
        e.scene.world.each_list(|uuid, l| {
            out.push_str(&format!("{:?}\t{}\t{}\n", uuid, l.name, l.at.is_some() as u8));
        });
        Some(out)
    }) {
        Some(text) => set_last(text.into_bytes()),
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn last_str() -> *const u8 {
    LAST.with(|l| l.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn last_len() -> u32 {
    LAST.with(|l| l.borrow().len() as u32)
}

#[cfg(test)]
#[path = "../../sim/tests/fixture/mod.rs"]
mod fixture;

#[cfg(test)]
mod tests {
    use super::*;

    fn why() -> String {
        LAST.with(|l| String::from_utf8(l.borrow().clone()).unwrap())
    }

    fn room() {
        let g = fixture::good("mission_accept");
        let (b, i) = (g.bundle.to_string(), g.inputs.to_string());
        unsafe {
            assert_eq!(load_bundle(b.as_ptr(), b.len()), 0, "{}", why());
            assert_eq!(load_inputs(i.as_ptr(), i.len()), 0, "{}", why());
        }
    }

    fn own() -> bool {
        with_or(false, |e| e.own.is_some())
    }

    /// Ticks as a room does them, `saved`: with a snapshot after each.
    fn run(ticks: std::ops::Range<u32>, saved: bool) -> Vec<u32> {
        ticks.map(|t| {
            assert_eq!((apply_recorded(t + 1), step()), (0, 0), "{}", why());
            if saved {
                assert_eq!(snapshot(t % 8), 0);
            }
            digest()
        }).collect()
    }

    /// The tick meets something that cannot be done.
    fn plant() {
        with_or((), |e| e.scene.world.fault = Some("planted".into()));
    }

    /// A tick with inputs that cannot be done.
    fn void(t: u32) {
        assert_eq!(apply_recorded(t + 1), 0);
        plant();
        assert_eq!((step(), why().as_str()), (1, "planted"));
    }

    #[test]
    fn a_void_tick_goes_back_to_the_callers_snapshot() {
        room();
        assert_eq!(snapshot(0), 0);
        let want = run(0..60, true);
        room();
        assert_eq!(snapshot(0), 0);
        assert_eq!(run(0..30, true), want[..30]);
        for _ in 0..3 {
            void(30);
            assert_eq!(digest(), want[29]);
        }
        assert_eq!(run(30..60, true), want[30..]);
        assert!(!own(), "a second snapshot, where there was one");
    }

    /// What the host asks for its way out of a room that this engine cannot follow: of the last tick that was played whole, in a rollback too.
    #[cfg(feature = "bridge")]
    #[test]
    fn a_refused_tick_leaves_the_answers() {
        use super::display_bridge::*;
        let text = |p: *const u8| { assert!(!p.is_null(), "{}", why()); why() };
        let ask = || {
            let hashes: serde_json::Value = serde_json::from_str(&text(hashes())).unwrap();
            let uuids: Vec<String> = hashes["entities"].as_array().unwrap().iter().map(|e| e[0].as_str().unwrap().into()).collect();
            let of = |f: unsafe extern "C" fn(*const u8, usize) -> *const u8, s: &str| text(unsafe { f(s.as_ptr(), s.len()) });
            let mut said = vec![hashes.to_string(), text(time_now()), text(displayed()), entity_count().to_string(), of(stamped_with, r#"["p-ann"]"#)];
            for u in &uuids {
                said.extend([of(stamps_of, u), of(encoded_entity, u)]);
            }
            assert!(uuids.len() > 5 && said[4].len() > 2, "{} entities, {}", uuids.len(), said[4]);
            said
        };
        room();
        run(0..20, true);
        assert!(!bridge_encode().is_null());
        let at_20 = ask();
        run(20..26, true);
        let at_26 = ask();
        void(26);
        assert_eq!(ask(), at_26);
        // Back to tick 19, and the second tick from there cannot be done.
        assert_eq!(restore(18 % 8), 0);
        run(19..20, true);
        void(20);
        assert_eq!(ask(), at_20);
    }

    #[test]
    fn a_void_tick_goes_back_without_one() {
        room();
        let want = run(0..60, false);
        room();
        assert_eq!(run(0..30, false), want[..30]);
        for _ in 0..3 {
            void(30);
            assert_eq!(digest(), want[29]);
        }
        assert_eq!(run(30..60, false), want[30..]);
        assert!(own());
    }

    /// A load that is refused between a tick's inputs and its step takes nothing of the way back. (What else it leaves alone: ts_harness/wasm_refusals.mjs.)
    #[test]
    fn a_void_tick_goes_back_after_a_refused_load() {
        for saved in [true, false] {
            room();
            assert_eq!(snapshot(0), 0);
            let want = run(0..60, saved);
            room();
            assert_eq!(snapshot(0), 0);
            assert_eq!(run(0..30, saved), want[..30]);
            assert_eq!(apply_recorded(31), 0);
            assert_eq!(unsafe { load_bundle(b"{}".as_ptr(), 2) }, 1);
            plant();
            assert_eq!((step(), why().as_str()), (1, "planted"));
            assert_eq!(digest(), want[29]);
            assert_eq!(run(30..60, saved), want[30..]);
        }
    }

    /// What was met in a tick that was given up is not the next one's.
    #[test]
    fn a_restore_forgets_the_tick() {
        room();
        assert_eq!(snapshot(3), 0);
        let at = digest();
        assert_eq!(apply_recorded(1), 0);
        plant();
        assert_eq!(restore(3), 0);
        assert_eq!((digest(), step()), (at, 0));
    }

    /// Another log comes between a tick's inputs and its step. Void, the world is as before those inputs, which is no
    /// other log's: what is kept of it is good. Done, it is made of what no log has.
    #[test]
    fn a_void_tick_takes_replaced_inputs_with_it() {
        let g = fixture::good("mission_accept");
        let mut other = g.inputs.clone();
        other["records"].as_array_mut().unwrap().push(serde_json::json!({"tick": 10, "peerId": "p-ann", "seq": 9000,
            "inputs": [{"kind": "control", "events": [{"action": "turnLeft", "state": "start"}]}]}));
        let (first, other) = (g.inputs.to_string(), other.to_string());
        let load = |i: &str| unsafe { assert_eq!(load_inputs(i.as_ptr(), i.len()), 0, "{}", why()) };
        for own in [false, true] {
            room();
            let at = run(0..10, false)[9];
            if !own {
                assert_eq!(snapshot(9), 0);
            }
            assert_eq!(apply_recorded(11), 0);
            load(&other);
            plant();
            assert_eq!((step(), snapshot(1), digest()), (1, 0, at));
            assert_eq!((apply_recorded(11), step(), snapshot(2)), (0, 0, 0));
            for slot in [2, 1] {
                assert_eq!(restore(slot), 0, "{}", why());
            }
            assert_eq!((forget_unused(1), digest()), (0, at), "{}", why());
            // (And what was made of them stays refused.)
            assert_eq!(apply_recorded(11), 0);
            load(&first);
            assert_eq!((step(), snapshot(2), restore(2), restore(1)), (0, 0, 1, 0));
        }
    }

    fn give(records: &serde_json::Value) -> u32 {
        let text = records.to_string();
        unsafe { set_records(text.as_ptr(), text.len()) }
    }

    /// The log's records given one tick after another, some of them only after a way without them, and what is not the next tick's.
    #[test]
    fn records_one_tick_at_a_time_are_the_log() {
        let g = fixture::good("mission_accept");
        let mut inputs = g.inputs.clone();
        let of = |inputs: &mut serde_json::Value, t: u32| -> serde_json::Value {
            fixture::records(inputs).iter().filter(|r| r["tick"] == t).cloned().collect()
        };
        room();
        let want: Vec<u32> = (0..60).map(|t| {
            assert_eq!((apply_player_records(t), step()), (0, 0), "{}", why());
            digest()
        }).collect();
        let none = serde_json::json!([]);
        room();
        let mut empty = inputs.clone();
        fixture::records(&mut empty).clear();
        let empty = empty.to_string();
        assert_eq!(unsafe { load_inputs(empty.as_ptr(), empty.len()) }, 0, "{}", why());
        assert_eq!(snapshot(8), 0);
        let mut given = 0;
        for t in 0..60 {
            let records = of(&mut inputs, t);
            if records != none {
                // (Two ticks without them, and back.)
                given += 1;
                let before = digest();
                for _ in 0..2 {
                    assert_eq!((apply_as_ts(), step()), (0, 0), "{}", why());
                }
                assert_eq!((restore(8), digest()), (0, before));
                assert_eq!(give(&of(&mut inputs, t).as_array().unwrap().iter().cloned().map(|mut r| { r["tick"] = (t + 1).into(); r }).collect()), 1);
                assert!(why().starts_with("records of other ticks than"), "{}", why());
                assert_eq!((give(&records), digest()), (0, before), "{}", why());
            }
            assert_eq!(apply_as_ts(), 0, "{}", why());
            assert_eq!((give(&none), why().as_str()), (1, "records between a tick's inputs and its step"));
            assert_eq!((apply_as_ts(), step(), snapshot(8)), (1, 0, 0));
            assert_eq!(digest(), want[t as usize], "tick {t}");
        }
        assert!(given > 1);
    }

    /// An input that TypeScript takes and this engine does not: the tick is not begun, and without it all goes on.
    #[test]
    fn an_input_dropped_here_alone_refuses_the_tick() {
        let g = fixture::good("mission_accept");
        let mut inputs = g.inputs.clone();
        let mut odd = fixture::ships(&mut inputs)[0].1.clone();
        odd["components"].as_array_mut().unwrap().retain(|c| !["ControlledBy", "DeathAIComponent"].contains(&c[0].as_str().unwrap()));
        let records = |uuids: [&str; 2]| serde_json::json!([{"tick": 10, "peerId": "p-ann", "seq": 9000, "inputs": [
            {"kind": "removeEntity", "uuid": uuids[0]}, {"kind": "addEntity", "uuid": uuids[1], "entity": odd}]}]);
        room();
        let want = run(0..20, true);
        for saved in [true, false] {
            room();
            let at = run(0..10, saved)[9];
            let pending = with_or(0, |e| e.scene.world.outbox.out.len());
            assert_eq!(give(&records(["nobody", "odd"])), 0, "{}", why());
            for _ in 0..2 {
                assert_eq!(apply_as_ts(), 1);
                assert!(why().starts_with("addEntity: odd: "), "{}", why());
                assert_eq!((digest(), dropped_count(), with_or(0, |e| e.scene.world.outbox.out.len())), (at, 0, pending));
            }
            assert_eq!(give(&serde_json::json!([])), 0, "{}", why());
            assert_eq!(run(10..20, saved), want[10..]);
        }
    }

    /// It would hold half a tick (and the encoder takes no pending events).
    #[test]
    fn no_snapshot_between_the_inputs_and_the_step() {
        room();
        assert_eq!((snapshot(3), apply_recorded(1), snapshot(3)), (0, 0, 1));
        assert!(why().contains("between a tick's inputs and its step"));
        assert_eq!((step(), snapshot(3)), (0, 0));
    }

    /// What the room before met, or was in the middle of, is not this one's.
    #[test]
    fn a_new_room_starts_clean() {
        room();
        let want = run(0..60, false);
        assert_eq!(apply_recorded(61), 0);
        plant();
        #[cfg(feature = "bridge")]
        assert_eq!(display_bridge::bridge_events(1), 0);
        room();
        with_or((), |e| assert!(e.scene.world.fault.is_none() && !e.scene.world.outbox.on && e.scene.world.outbox.out.is_empty()));
        assert_eq!(snapshot(0), 0);
        assert_eq!(run(0..60, false), want);
    }

    /// A caller that was given no room for its bytes.
    #[test]
    fn a_null_pointer_is_refused() {
        room();
        unsafe {
            dealloc(std::ptr::null_mut(), 5);
            assert_eq!((load_bundle(std::ptr::null(), 5), load_inputs(std::ptr::null(), 5)), (1, 1));
            #[cfg(feature = "derive_hulls")]
            assert_eq!(add_data_file(alloc(3), 3, std::ptr::null_mut(), 5), 1);
        }
        assert!(why().contains("null"), "{}", why());
        assert_eq!((apply_recorded(1), step()), (0, 0));
    }

    /// Once nothing keeps a way back there is none for a tick that has begun.
    #[cfg(feature = "raw_step")]
    #[test]
    fn raw_steps_are_not_turned_on_or_off_inside_a_tick() {
        room();
        assert_eq!((raw_steps(1), apply_recorded(1), raw_steps(0)), (0, 0, 1));
        assert_eq!((step_raw(), raw_steps(0), apply_recorded(2), step(), snapshot(0)), (0, 0, 0, 0, 0));
    }
}
