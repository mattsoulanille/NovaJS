# rust/: Rust simulation-core experiment

An experiment, not part of the game: it is not built by turbo, not in the
production build, and not deployed. The question it answers is whether a Rust
simulation core compiled to wasm is fast enough at rollback resimulation to be
worth having (Matthew's bar: at least 3-5x the TypeScript engine on the same
slice). The findings go in `REPORT.md`.

**The TypeScript engine is the oracle.** Everything here is ported from the TS
source and checked against it tick by tick, bit for bit. Measured quirks are
deliberate and are ported as they are.

**Content rule:** the Rust code is a data-driven engine. It embeds no names,
art, text or levels from any existing game. Tests and benchmarks use the
repo's own original scenario (`packages/nova/test_fixtures/synthetic`). The
parser comparison may also run locally on installed game data, but nothing
from that data is ever copied or committed.
That goes for its names, ids, counts, maxima and timings too, in code comments, docs and
commit messages alike: they stay in the git-ignored `rust/out/`. Before every push run
`node rust/check_outgoing.mjs` (it says how to make its local name list) and read your own diff.

New here, and only want to check it against TypeScript? `CHECKING.md` is one page.

## Layout

```
rust/
  Cargo.toml, Cargo.lock      workspace (pinned deps: serde, serde_json only)
  crates/detmath/             bit-exact port of nova_ecs/deterministic_math.ts + Random
  crates/sim/                 the simulation slice (World, components, systems, trace)
  crates/bridge/              what the display is told of each frame (PROGRESS.md "What the display is told", bench/README.md "Bridge")
  crates/sim_wasm/            raw C-ABI wasm exports (no wasm-bindgen)
  crates/cli/                 `nova_sim`: run / rollback / parse / detmath helpers
  crates/resource_fork/       read side of packages/resource_fork (resource fork + .rez)
  crates/novaparse/           the simulation's records from packages/novaparse (no deps but resource_fork)
  crates/novaparse_wasm/      raw C-ABI wasm exports for the parser
  crates/scene_hulls/         scene hull templates derived from game data files (bundle-free hulls)
  ts_harness/                 Node scripts driving the TS oracle and the wasm build
  ts_harness/refusal_coverage.mjs  refusal reloads / dry volleys in a trace (original engine limits)
  ts_harness/spawn_coverage.mjs  how spawned hulks and gate users came, and their fate, in a trace
  ts_harness/barrel_coverage.mjs  new ships whose guns went from barrel to barrel, in a trace
  ts_harness/hold_coverage.mjs  every change of a hold in a scene; --check: what hold_of_all and hold_full are for happened
  ts_harness/dropped.mjs      what a scene says is dropped (`dropped`), and TS's run without it
  ts_harness/split_bundle.mjs     makes the two files of today of an old bundle
  ts_harness/real_rooms.mjs       every real system: which of them the engine refuses at load (local data)
  ts_harness/weapon_refusals.mjs  wëaps that are not ported, on every way into a room: all refused
  ts_harness/survey.mjs       real client play recorded and played in Rust, all in one: `node rust/ts_harness/survey.mjs --seed 1 --measure`
  ts_harness/record_rooms.mjs, replay_rooms.mjs, report_rooms.mjs  its parts: rooms of TS's own clients (DESIGN_DERIVE.md section 10)
  ts_harness/browser_sessions.mjs, browser_play.mjs, play_patches.json  its real clients in headless browsers, and the data that some of them play on
  ts_harness/browser_deeds.mjs  what a pilot does in such a session (orders, hails, plunder, fighters), shared with real_sessions.mjs
  ts_harness/room_world.mjs   a recorded room's world in TS, at its start or at a baseline
  ts_harness/real_finds.mjs, real_sessions.mjs, record_real.mjs, real_test.mjs  the final test on real play, on the installed game data (local only; CHECKING.md, "Real play")
  ts_harness/joiner_state.mjs what a late joiner has that the room has not, and the reverse, in TS alone (DESIGN_BASELINE.md)
  ts_harness/baseline_parts.mjs  every component in the baselines of recorded rooms, and how it crosses
  ts_harness/ai_soak.mjs      seeded random ai-stage scenes, TS vs native vs wasm (trace + digest)
  scenes/*.json               scene definitions (ships, npcs, ticks, input seed, slice stage)
  slices.json                 TS system allowlist per slice stage
  trace_schema.json           the state both engines trace, per entity kind
  check_outgoing.mjs          before every push: does it carry anything of the installed game data?
  parity.sh                   one-scene parity check (TS vs native vs wasm, trace + digest, rollback)
  tiny.sh                     every scene, test and soak with lists of 2 entries inline, against TS and the normal build
  ts_harness/refusal_names.mjs     every TS component is read or refused by name (crates/sim/src/known.rs)
  ts_harness/unread.mjs       what a bundle may say unread (known.rs `PASSES`): that no tick of TS reads it, in every scene
  ts_harness/two_joiners.mjs  joiners from different ticks of one room, each with its own late records: one digest, one state
  ts_harness/plain_state.mjs  what may look otherwise in two peers of one state, by name, and how often it did (DESIGN_BASELINE.md 6.6); --check
  ts_harness/take_ids.mjs     ships that lose their uuid to one that the room makes, in any scene, against TS (tiny.sh: the scenes of TAKEN)
  ts_harness/load_time.mjs    how long a late joiner takes: the tables, the room, the baseline, the catching up; first rollbacks and memory, with one room and two (DESIGN_BASELINE.md 6.3; catch_up.mjs: the reckoning)
  ts_harness/keep_memory.mjs  how high the memory goes of an engine that is kept from room to room, with full rings
  ts_harness/first_run.mjs    what a first run in a fresh process pays, by the ways a client could go: a new worker, one module posted to all, a worker that is kept, a warm-up (DESIGN_FIRST_RUN.md)
  ts_harness/display_texts.mjs what the display is told of a joiner's room, against TS's baseline, both ways, read at the far end when all that was freed is written over; --one-room: and what one holds that follows the room to a later baseline
  ts_harness/display_follow.mjs  a display holds the same whether its peer goes back, frees and had another room before, or only plays
  ts_harness/display_gap.mjs  a display that hears nothing for a while, in a room whose log grows and which frees meanwhile, holds what one holds that heard all
  ts_harness/display_many_strings.mjs  a display that has been told as many strings as it may (crates/bridge, STRINGS)
  ts_harness/kept_rooms.mjs   one engine and one display kept over many rooms, with rollbacks, ways given up and refusals of all kinds, against TS's own encoder (kept_ref.mjs writes that down first)
  ts_harness/every_weapon.mjs every wëap of a data set, fired in a room of its own, TS against Rust, and whether it did what it is for
  ts_harness/odd_rooms.mjs    rooms at random for shapes at the edge of what data can say; crowded.mjs: a scene with so many npcs more
  ts_harness/fuzz_data.mjs, fuzz_parser.mjs  random values in the records of a scene, and in the data file itself (both parsers)
  ts_harness/two_states.mjs   the states of two starts of one room at one tick, by names, for diff
  ts_harness/load_time_ts.mjs the same of TS's own joiner; it also makes a start in the middle of a scene
  ts_harness/session_rooms.mjs every system as a session begins it: a world that nobody has stepped, and on its first tick every kind of input (synthetic; `--set installed`: local data)
  ts_harness/wrong_data.mjs   a room that is played on other data than it was made on fails, whatever it says of itself
  ts_harness/real_joiners.mjs late joiners of real systems, drawn by a seed (local data; local_data.mjs reads them)
  ts_harness/refusals_alike.mjs  two builds say the same of thousands of broken baselines, word for word
  ts_harness/own_checkout.mjs the TS played against is this checkout's, or nothing starts; --check: every script asks it first
  ts_harness/flying.mjs       the moments of shots, beams and blasts that scene_baselines.mjs --at flying joins at
  ts_harness/late_log.mjs, stale_fuzz.mjs  a log that changes while the room runs: records come late, snapshots go stale (late_room.mjs: what they share)
  ts_harness/tick_records.mjs a log given one tick at a time, as the game does (`set_records`), late and with what is not true for a while, against the whole log
  ts_harness/replay_difference.mjs  what both engines at once found in a game (comparing_core.ts writes it), played again on both, natively or `--wasm`
  ts_harness/random_room.mjs  a room at random with pilots replaced, doubled and removed on the tick of their inputs, for tiny.sh
  ts_harness/near_check.mjs, near_rooms.mjs  the rocks near a fuse, counted against a plain walk over all: any bundle, and random rooms made for it
  ts_harness/small_room.mjs   a small room of its own for replay_rooms.mjs, for the plants; --moved: with a pilot who moves over into a prize, and baselines
  ts_harness/component_sweep.mjs   each TS component on every kind of ship and of the room's own things: held or refused; and numbers as -0
  ts_harness/joiner_lacks.mjs      what a late joiner of TS itself lacks: its room against the server's, with cold caches
  ts_harness/load_coverage.mjs     whatever TS can have in a room, a scene shows it at the load
  ts_harness/list_soak.mjs    how often each list crossed its inline size in the soaks; 0 fails
  crates/sim/tests/records.rs      odd records in a room, old or young: each falls alone
  DESIGN_TABLES.md            the game's tables loaded apart from the room: the design, and its steps
  NO_PANIC.md                 bad data and input: what is refused where, and the audit behind it
  ts_harness/broken_fixture.mjs    writes crates/sim/tests/broken_bundles.json (synthetic scenes)
  ts_harness/apart.mjs             a bundle in two texts, tables and room, is what it is as a whole
  ts_harness/wasm_refusals.mjs     what a running wasm room refuses changes nothing
  digest_perturb.sh           the digest's mismatch-detection test
  parser_diff.sh              parser differential check (TS vs native vs wasm)
  bench/                      the benchmark: run_all.sh, method in bench/README.md
```

**In a worktree, give turbo a cache of its own.** Turbo shares one among all worktrees of a
repository, and out of it can come a `dist` that another one built. `own_checkout.mjs` then ends every
script with "was built from another ...". That says nothing about the check that was to run: build
again, and run it again. `survey.mjs` has its own cache in `rust/out/turbo_cache`; by hand it is

```
npx turbo run build --cache-dir rust/out/turbo_cache     # with --force, if a wrong dist is there already
```

Build outputs go outside the worktree: `CARGO_TARGET_DIR=/mnt/data/cargo-target/<topic>`.
`rust/out/` (scene outputs) is git-ignored.

## Running the checks

```
npx turbo run build                     # once: the TS packages the harness imports
rust/parity.sh rust/scenes/flight.json  # TS oracle vs Rust native vs Rust wasm, rollback
rust/parity.sh rust/scenes/guns.json    # weapons stage (also guns_seam, turret)
rust/parser_diff.sh                     # parser: TS vs Rust, every sim record type (see "Data parser")
HULLS=rust rust/parity.sh rust/scenes/combat.json   # Rust runs derive their hulls from the data files
rust/parity.sh rust/scenes/combat.json  # combat stage
ALL_FLAGS=1 rust/parity.sh rust/scenes/combat.json  # with every flag of `sim::flags` on from the start
node rust/ts_harness/derive_hulls.mjs $CARGO_TARGET_DIR/release/nova_sim    # every shïp and oütf, as TS completes a ship of it (--data stock|plugins: local data)
rust/tiny.sh                            # everything again with tiny lists, so that they live in their pools
node rust/ts_harness/detmath_diff.mjs $CARGO_TARGET_DIR/release/nova_sim
cargo test --release -p sim --test broken --test refused --test records      # broken data and refused inputs (NO_PANIC.md)
node rust/ts_harness/scene_room.mjs rust/scenes/mission_accept.json <scratch>/room --at 25 --bundle <parity outDir of mission_accept>/baseline.json
node rust/ts_harness/wasm_refusals.mjs <sim_wasm.wasm> <parity outDir of mission_accept>
node rust/ts_harness/apart.mjs <nova_sim> <sim_wasm.wasm> <bundle.json> <inputs.json>...    # in two texts, all rooms on one set of tables
```

The wasm calls that can fail (`load_*`, `step`, `apply_*`, `snapshot`, `restore`)
return 0, or 1 with the reason in `last_str`. **A live room steps with
`sim::try_step`**, which is what the wasm `step` is; `sim::step_raw` is for
benchmarks and tests (NO_PANIC.md, "Refused in mid-room").

`parity.sh` records the scene's inputs, runs the reduced TS world (writing
`bundle.json`, `bundle.ships.json`, `ts_trace.jsonl` and `ts_digest.jsonl`), runs the native and
wasm builds on the bundle, and compares: TS vs native, native vs wasm (the
per-field trace, every tick), the whole-state digest TS vs native and native
vs wasm (every 60 ticks and at the end; `DIGEST_EVERY=1` for every tick; see
"Whole-state digest"), then the rollback check (run to the midpoint,
snapshot, run to the end, restore, rerun: trace AND digest identical at every
tick) natively and in wasm. The comparator prints the first divergent
tick, entity and field, and a coverage line listing traced fields that never
changed in the run, so a vacuous pass (nothing moved) is visible.

## Design

### The reduced TypeScript world

`ts_harness/scene_world.mjs` builds the real world with `makeSystem(system,
syntheticData, 'worker', { npcs: false })`, then removes every system not in
`slices.json[scene.slice]` (World.removeSystem; harness-only). This keeps the
real ECS, component storage and system implementations, minus the ~150
systems the slice does not port. It is the fair comparison for the benchmark;
the full world is reported separately as not comparable.

**Removing systems must not reorder the rest.** The World re-sorts its
systems topologically after every removal, and a `before`/`after` edge that
ran through a removed system is lost, so the kept systems can come out in a
different relative order than in the full world (seen in the combat stage:
DropExplodingTarget jumped ahead of ProjectileGuidanceSystem, a one-tick
missile divergence). `reduceWorld` therefore installs the FULL world's order
restricted to the kept systems after the removals (`world.setSystems`,
harness-only), and `run_scene.mjs` asserts the world still runs in that
order at the end (`assertFullOrder`). The ordering pins the weapons stage
needed before this are gone.

**Ships are puppets:** `makeShip` + `DeathAIComponent` (a death removes them,
as for an NPC), no AI components, no `ControlledBy`. Only recorded inputs steer
them. They are staged with `completeEntity`, placed from the scene, inserted,
and the world steps once with no input.

**Genesis = the TS world after that first step.** The first step runs the
`Provide` systems that complete freshly inserted entities. `bundle.json`
holds the genesis state of every traced entity (all its components,
JSON-safe), time, RNG state, id counter, the TS `systemNames` of the reduced
world, and the synthetic Ship/Weapon/Outfit data. The Rust engine starts from
this bundle and makes every ship that comes later itself. What TS makes of
those is in `bundle.ships.json`, for `nova_sim derive` alone.

### Rust state layout (`crates/sim`)

- `World` holds everything a snapshot captures: `time`, `rng` (sfc32 state),
  `id_counter` (IdFactory), `next_insertion`, `entities`, the group tables
  (`ship_parts`, `ship_status`, `projectile_extra`, `travel`,
  `world_entity`), and the event queue (empty between ticks), plus the
  derived uuid table (`uuid_index`, rebuilt at restore). Build one with
  `World::new`. Snapshot = `World::snapshot_into(&mut Snapshot)`,
  a compact byte encoding of the present components (`snapshot.rs`, see
  "Rollback snapshots"); restore = `World::restore_from(&Snapshot)`.
- `entities: Vec<Entity>` in TS **insertion order**: the order the TS
  EntityMap and every TS query cache visit entities (nova_ecs query_cache.ts
  `inInsertionOrder`). Removal preserves order. Lookups by uuid
  (`index_of`/`get`/`get_mut`) go through the uuid table (`UuidIndex`:
  uuid -> insertion order plus a hint of the row, checked against the row's
  insertion order; open addressing, never iterated), and only when the hint
  is stale a binary search by insertion order, which is always ascending; any
  uuid may be inserted at any time (decision 6). `World::insert` is TS
  `EntityMap.set`: a live uuid is replaced in place (same position and
  insertion order, old groups freed), any other uuid is appended with the
  next insertion order; it returns the entity's index. Removal leaves a tombstone (`Kind::Removed`,
  no components, invisible to `index_of` and to every component filter).
  `step` ends with `World::compact_when_due`, which drops them once 16 have
  gathered, so **up to 15 tombstones may exist between steps**; indices stay
  valid within a step. Code outside the systems that walks a world must use
  `World::live()`, not `entities` (the digest, trace and display do;
  snapshots leave tombstones out).
- `kinds: KindIndex` lists the rows of each kind (`ships`, `shots`,
  `missiles`, `rest`, `live_shots`), each in insertion order, derived like
  the uuid table. A system that acts on one kind walks its list. A system
  that acts on several kinds AND whose order reaches state must still visit
  them in `entities` order.
- `Entity { uuid, insertion_order, c: Components }`. `Components` is a fat
  struct of `Option<...>` fields, one per TS component the slice uses, so a
  TS system with args (A, B, Optional(C)) ports as "for each entity with A
  and B in order, reading C if present". Keep components `Copy`/allocation
  free where possible (snapshot cost).
- Rarer state lives in **groups** (`groups.rs`, decision 4): `Copy`
  structs of `Option` fields in a `SlotTable<G>` (slots + free list),
  referenced by an `Option<u32>` handle in `Components`. Ship-only bulk
  state (WeaponsState, WeaponsComponent, OutfitsState, Npc) is the `ShipParts` group (`Components::parts`), so projectiles
  and blasts stay small (`Entity` 664 B with its four new group handles, was 1536 B; animation frame
  ranges are u16, hull turn signs i8). Use `World::group` /
  `group_mut` / `group_or_insert`, `World::insert_with_parts`,
  `World::remove_at` (frees the groups) / `World::parts`.
- **Lists** whose bound is not small and fixed are a `spill::List<T, N>`: up to `N` entries inline, all
  of them in a pool of the group's table above that (`INLINE_OUTFITS` 32, `INLINE_WEAPONS` 16, `INLINE_CARGO` 64,
  `INLINE_LIVE` 128, and those of `AmmoStock`, `Dominated`, `Route`, `Via`, `OwedStrings`, `Demanders`, `Payroll`;
  `DESIGN_CAPS.md`). Read and write one through its table's pool (`ShipParts::outfits_in(&spill)`, `World::parts`).
  A list has one owner: no `Copy`, `dup` for another one's, `release` before it is dropped or written over;
  `World::check_lists` finds one that leaks, has two owners, or is free and still referred to. A new list is a
  field of a group (`groups.rs`, "Adding a field"), and is written, hashed, freed and checked with the rest.
- A few inline arrays are small and bounded by the data (`SubCounts` 8, `Fuses` 8, `Bribes` 16, `StellarHaggles` 16,
  `MAX_GATE_ARRIVALS` 8); the Require / Contribute masks have 256 bits. `limits.rs` refuses a bundle whose
  data could fill one; its header has the bound of each. Give a new one a row there. Scenes `outfits_many`, `player_masks`.
- `Uuid` is `Genesis(i)` (the i-th genesis name, e.g. "ship0"),
  `Named(i)` (any other fixed uuid string, interned in `Data::names` at
  load: `Data::intern`, `Data::named`) or `Minted { kind, n }` = TS
  `IdFactory.next(kind)` = `"${systemId}:${kind}:${n}"` (`IdKind::Other`
  for interned kind strings such as `bay:<owner>`: `Data::intern_kind`).
  `Data::format_uuid` gives the exact TS string for traces; `uuid_cmp`
  orders like JS strings (UTF-16), without allocating.
- `Data` (static, never snapshotted): id prefix, genesis names, the game data
  from the bundle. Hull geometry and other immutable per-type data belong
  here, referenced by index from components.

### Rollback snapshots (`crates/sim/src/snapshot.rs`)

The game keeps 360 snapshots (`ROLLBACK_HISTORY_CAPACITY`). In phase 1 a
snapshot was a `World::clone_from`. Every entity then carried all 600 B of
`Components` and every ship all of `ShipParts` (800 B then) in each ring slot,
which put wasm at 317 MiB with the ring full at 200 ships (TS heap:
188 MiB).

**Since the perf56 pass** the codec below also leaves out what it can
rebuild exactly: a component bit-equal to that of the entity's *twin* (the
previous entity with the same shïp or wëap) is one mask bit, a hull pose
that follows from movement and animation is one bit, and stats, weapon slots
and Npc are packed field by field. Every shortcut is taken only after encode
compared the bits. The ring at bench200 went from 118 to 29 MiB and rollback
got 10-16% faster (cold memory was most of the cost), although a restore into
warm memory got slower. The module comment of `snapshot.rs` is the
reference; the figures in the rest of this section are from before it.

A slot of the ring that is new, or too small, gets its room at once, by the
size of the last snapshot (`World::snapshot_in`); it used to grow from nothing in
some 45 steps for 110 KiB.

**What a snapshot holds.** A `Snapshot` is one byte buffer:
- the header;
- per entity: uuid, insertion order, kind, a u64 presence mask, and each
  present component;
- per group the entity has: its handle, then the group's own mask word and
  its present fields (ships: only the `n` used weapon and outfit slots);
- per group table (header): its length and free list.

Each component is copied in raw (`Wr::raw`): one unaligned copy of the
whole payload struct, its inner `Option`s and padding included, into a
`Vec<MaybeUninit<u8>>`. Restore starts each entity from the all-absent
`Components::new(kind)` template (one 600 B copy) and writes only the
present components. Writing every field, absent ones too, made restore
twice as slow. The encoder fills in the mask as it writes. The buffer
grows by `len/16`, not by doubling. It ends with `PAD` bytes of
padding, so the decoder checks bounds once per entity.

**Exactness.**
- `nova_sim rollback` (in `parity.sh`) runs `snapshot::verify_roundtrip`
  at every tick after the snapshot point. It decodes into a scrambled world and
  compares `Debug` output (every field; -0 is visible, and NaN payloads
  are raw byte copies), on top of the trace and digest rollback checks.
- Every rollback check, native and the three in wasm, also compares the
  **whole state** with the straight run's after every true tick, and names the
  first field that differs. `sim::state` hashes the `Debug` text of
  everything a snapshot holds: the World destructured without `..`, every
  entity with its groups in place of their handles, no tombstones. Trace and
  digest show only what TS has a word for, and the round trip sees only a
  snapshot of the state it was just taken from. `ts_harness/plants.mjs`
  plants a fault that both miss (34).
- `snapshot::tests::roundtrip_exact` covers every component, a freed
  parts slot, -0, NaN and infinity.
- Dropping one decode line fails the rollback check at the first tick
  that entity exists (checked by hand).

**Uninitialised bytes.** A snapshot's bytes are not all written, so they are never compared, hashed or sent; only `decode` reads
them, each as the type that was written there, so that padding becomes padding again. They are:
- the `PAD` bytes at the end;
- padding of what `Wr::raw` copies whole: `Hull`, `AnimFrames`, `MovementPhysics`, `ShipPhysics`, `Disabled`, `Blast`, both cloak
  capabilities; entries `(u16, f64)` of oütfs, cargo, `Bribes` and `Fuses`, `(u16, u32)` of `SubCounts`; `Mission`, `Live`,
  `aggression::Entry`, `Haggle`, `StellarHaggles`, `SentHail`, `Boarding`, `Boarded`, `Attribution`, `Marker`, `Jump`, `Spawner` with its `GateArrival`s,
  `Asteroid`, `Debris`, `reputation::Item`;
- the room of an `Option`'s value where there is none, in those and in `CloakActive`, `Assisting`, `ChooseRandomTarget`,
  `ReinforcementCall`, `StellarTarget`, `Autopilot`, `Analog`, `ActiveSecondary`, `WormholeWindow`, `nav::GateArrival`.

Writing these field by field leaves none, but made the native restore slower. A new raw component needs no thought about it.

**The lists.** After every tick, restore and rerun each rollback check, native and wasm, asserts that the pools
hold exactly the lists in use (`World::check_lists`; cheap enough to call after every input), and that every used slot of a group is one entity's.
- `nova_sim lists <bundle> <inputs>` checks it in a straight run, beside a second room whose pools are shuffled every few ticks
  (trace, digest and state must not notice), and prints how long each list got and how often it crossed.
- `nova_sim reuse <bundle> <inputs>` (in `parity.sh` and `tiny.sh`) frees all that nobody names any more, every tick, with rollbacks, with the
  log read again and with numbers given in another order: nothing may show (`DESIGN_CAPS.md` 11). `caps_visitors` has hundreds of pilots pass
  through one room; `visitors: {count, every, stay}` in a scene says how many. A room calls `forget_unused(slot)` when it likes.
- `rust/pilots.sh [count]` has 5000 pass: against TS by the digest, and engines against each other after every tick, with the log read in pieces
  (`crates/cli/src/pilots.rs`); no table and no memory may grow with the room's age. `tiny.sh` does it with the hundreds of `caps_visitors`.
- `nova_sim days <bundle> <inputs> <laps>` plays the inputs over and over, without a restore: nothing leaks, the pools stop growing (`caps_days`).
- `nova_sim run ... --inputs-told <file>` writes for every input whether it was applied, dropped or nobody's, the digest right after it and
  the pilot's keys: `replay_rooms.mjs` compares each with TS's.
- `nova_sim run ... --states <file>` writes the hash of the whole state after every tick.
- `rust/tiny.sh` builds with 2 entries inline (feature `tiny_lists`, which does not compile without `NOVA_TINY_LISTS=1`, in target
  directories of its own) and runs everything there: ordinary scenes never touch a pool otherwise. Scenes and soaks must also have the whole state of the normal build's
  after every tick. Each bundle is played in two texts as well (`apart.mjs`). It runs `refusal_names`, `unread`, `component_sweep`, `wasm_refusals` and `weapon_refusals` too, and in every run, in both builds,
  the seeds that found something once (`ALWAYS`: 16241 and 39401), with the options that they were found with.
- `node ts_harness/late_log.mjs <sim_wasm.wasm> <dir>...` plays the log as a client gets it: records come late, the room goes back for them, and what is
  unused is freed meanwhile (`forget_unused`). `stale_fuzz.mjs`, called the same way, has the log gain and lose records at random and asks which
  snapshots may still be restored. `tiny.sh` runs both on every scene with records and on nine rooms of `random_room.mjs`.
- `ai_soak.mjs ... --player --missions --lists` starts pilots a few entries under or over the inline sizes (`--tiny-lists`: those of the tiny
  build); `list_soak.mjs <log>...` adds the crossings up, those inside a rollback too. Some pilots are there to cross all the time
  (`clerk`, `jumper`, `heir`, `tax`, `crew`, `keeper`, `chief`), so that every list crosses both ways, also in a rollback, whatever the seed.
  The few that cannot are named with the reason.
- Scenes, each over at least one size: `caps_cross`, `caps_player`, `caps_live`, `caps_payroll`, `caps_rejoin`, `caps_prize`, `caps_magazine`, `caps_leave`, `caps_odd`, `caps_full`, `caps_days`, `caps_visitors`.

**Measured** (bench scenes, ring full; `nova_sim memprobe` allocated bytes
per snapshot and ring total; `nova_sim snapbench <bundle> <inputs> 300 0`
native at tick 300):

| scene | phase 1 per snapshot | now | ring, phase 1 → now | snapshot / restore µs, native (phase 1 `clone_from`) |
|---|---|---|---|---|
| bench10 | 29 KB | 13 KB | 10.2 → 4.6 MiB | 0.18 / 0.26 (0.14) |
| bench50 | 132 KB | 55 KB | 46.2 → 19.3 MiB | |
| bench50_fire | 194 KB | 88 KB | 68.2 → 31.1 MiB | |
| bench200 | 526 KB | 222 KB | 184.9 → 78.1 MiB | 4.49 / 5.59 (4.3–5.6) |

Quick bench (`BENCH_QUICK=1 rust/bench/run_all.sh`, 2026-12-23, shared
box with load 1.3–3.7, so expect ±10%). Before = 33df894b, after = 5828ce11.
Wasm linear memory against the TS heap with the 360-snapshot ring full:

| scene | wasm before | wasm after | TS heap |
|---|---|---|---|
| bench10 | 19 MiB | 9 MiB | 22 MiB |
| bench50 | 84 MiB | 31 MiB | 57 MiB |
| bench50_fire | 133 MiB | 47 MiB | 66 MiB |
| bench200 | 317 MiB | 103 MiB | 185 MiB |

Wasm rollback speedup vs TS in Chrome's worker. Before is one pass. After
is the median of 3 interleaved passes (Chrome-only run, 5f2be636):

| scene | K=1 | K=8 | K=30 | K=60 |
|---|---|---|---|---|
| bench10 | 19.7× → 17.0× | 9.7× → 9.9× | 9.5× → 8.6× | 8.6× → 8.5× |
| bench50 | 18.7× → 20.2× | 10.2× → 10.6× | 7.8× → 8.3× | 7.7× → 7.9× |
| bench50_fire | 19.1× → 16.7× | 10.3× → 9.8× | 6.9× → 7.3× | 6.9× → 6.5× |
| bench200 | 24.0× → 22.2× | 10.5× → 9.6× | 7.9× → 7.5× | 7.1× → 7.4× |

At bench200 the wasm snapshot costs 7.0 µs in Chrome (was 4.2) and
restore 7.7 µs (was 5.8), against a 67 µs step. Natively both match
`clone_from`. Wasm runs these scalar copy loops relatively slower than the
`memory.copy` a `clone_from` compiles to, so a resimulated tick costs
about 4% more. Every speedup stays at or above 6.5×.

**Options considered.**
- **Field-by-field packing** (the first version: bit-packed flags, -0/NaN
  as raw bits, frame ranges as u32) was 30% smaller still: bench200 51 MiB
  ring. But snapshot+restore was 3.5× slower than `clone_from` (restore
  37 ns per entity, then 28 ns in place), which cost 10–40% of the K = 1
  speedup in Chrome. Raw component copies with the template restore are
  as fast as `clone_from` and still meet the memory target by a wide
  margin.
- **Delta snapshots against a keyframe.** Restore would cost a keyframe
  plus up to N deltas, and every moving entity's MovementState and hull
  pose change every tick, so a delta is most of a snapshot anyway.
- **Copy-on-write chunks shared between ring slots.** These share nothing
  while entity rows hold hot data: every chunk holds some entity that
  moved. Sharing would need a hot/cold split of the live layout (immutable
  components in chunked `Rc` pages, kept stable by slot allocation rather
  than compaction), which changes how every system reads them. In the
  current encoding the immutable components (physics of shots, frames,
  templates, collision sets, static indices) are roughly 30–40% of the
  bytes, so this is the next lever if memory ever matters again. It is not
  needed for the target.

### State layout for the full simulation

Phase 1 holds 26 TS components in one `Components` struct plus the
`ShipParts` side table. The full simulation has about 115 components with a
snapshot policy in `snapshot_policies.ts`, plus the serializer-registered
rest: roughly 150 component types. It also has about 70 event types and 3
mutable simulation resources. This section is the plan for holding all of
that. Porters adding components follow the checklist at the end.

#### What the TS world holds (survey, oracle `2113c173`)

- **Components.** `new Component` appears 213 times outside tests in
  nova_plugin and nova_ecs. That count includes display and client
  components, which never reach a simulation world. By plug-in directory:
  ship 37, player 29, core 20, combat 15, travel 13, npc 12, reputation 4,
  escorts 3, ncb 3, spawn 3, and one each in missions, encounters and pilot.
- **Snapshot policies** (`configureSnapshotPolicies`) put each component
  into one of four classes:
  - `share`: immutable after creation (ShipData, ProjectileData,
    AnimationComponent, Source, Owner, FiringGroup, CreateTime, Guidance,
    hulls, ...).
  - `clone` / `compact`: mutable state.
  - `skip`: derived at restore from outfits (ShipPhysics, Cloak,
    CloakScanner, Iff, Repair).
  - serializer default: the rest.

  The Rust layout follows the same split. Immutable data is an index into
  `Data`. Derived data is not held, or is held and re-derived. Mutable data
  is a component.
- **Resources.** About 157 `new Resource` calls. Only three are simulation
  state (`SIMULATION_RESOURCES`: time, random, idFactory). The rest are
  either constant per room (FixedTimestep, SystemId, MissileGuidance, Govts,
  LegalGeography, reinforcement and defense fleet tables, game-data caches)
  or machinery (serializer, snapshot policies, derivers, query caches).
- **Named singleton entities.** The `SingletonComponent` entity, `planet
  <id>`, `asteroid field`, `npc spawner`, `reinforcements`, room rules and
  room speed are ordinary TS entities. They are inserted in order, iterated
  by queries and hashed.
- **Entity identity.** `EntityMap.set` on an existing uuid replaces the
  entity and keeps its position. A deleted uuid that is set again gets a new
  insertion order at the end. Boarding (pilot/prize uuids) and mission ship
  changes re-insert uuids. Player ships use peer-chosen uuid strings, and bay
  fighters mint `bay:<owner>` kinds.

#### Decisions

1. **One home per component.** Each TS component lives in exactly one Rust
   place: a field of `Components`, or a field of one side-table group. A
   query "with A and B" must never need to look in two places.

2. **The live layout and the snapshot format are separate.** Live state is
   fixed-size, `Copy` and heap-free, laid out for system access. Snapshots
   are a compact byte encoding of it (`snapshot.rs`, below). Either can
   change without the other. Phase 1 tied them together: a snapshot was a
   `clone_from` of the live World, so every absent `Option` cost bytes in all
   360 ring slots. That is why wasm used 323 MiB at 200 ships.

3. **`Components` keeps the core.** It holds what most simulated entities
   carry or what hot systems touch every tick: kind, MovementState,
   MovementPhysics, hulls, target, collision sets, Source/Owner/FiringGroup,
   Shield/Armor, the static-data indices, and the small combat markers.
   Keep it at about 600–800 bytes. It is the unit the step's loops stream
   through.

4. **Everything else goes in groups.** Components that co-occur on one kind
   of entity form a group: a `Copy` struct of `Option` fields kept in a
   `SlotTable<G>` in the World, referenced by an `Option<u32>` handle in
   `Components`. `ShipParts` (WeaponsState, WeaponsComponent, OutfitsState)
   is the first group. `SlotTable<G>`, the `Group` trait and the
   `opt_group!` macro are in `groups.rs` (done: `ShipParts`, and the
   skeletons `ShipStatus`, `ProjectileExtra`, `TravelState`,
   `WorldEntityState`, each with a handle, a snapshot mask bit and a
   digest `View` field). Planned groups:

   | group | components (TS) |
   |---|---|
   | `ShipParts` (done) | WeaponsState, WeaponsComponent, OutfitsState, then Cargo, Fuel, ShipPhysics, ActiveSecondaryWeapon |
   | `ShipStatus` (skeleton) | Disabled, Exploding, CloakActive, FoldState, Ionization, IsIonized, IonizationColor, ShieldFlash, VulnerableToPD, Repair/Cloak/Iff capabilities (derived), DamageAttribution, Booty |
   | `NpcState` | Npc, Aggression, ChooseRandomTarget, Follow, Formation, ShootAllWeapons, SystemHold, ContrabandScanned, Pers, StellarDefender, ImmuneToPlayer |
   | `EscortState` (NPC side done: Formation, EscortCommand, BayFighter, Return) | EscortCommand, EscortIdentity, EscortOrders, PlayerEscort, BayFighter, Return, ReturnWhenTargetRemoved, CollectableEscort |
   | `PlayerState` | ControlledBy, ShipControlState, AnalogControl, Credits, EscortPayroll, LegalRecords, CombatRating, ControlBits, ActiveRanks, AggressionSuppressGovts |
   | `TravelState` (skeleton) | Jump, HyperspaceArrival, ArrivalBrake, PendingMissionJump, MissionShip, Boarding, Boarded |
   | `WorldEntityState` (skeleton) | Planet, PlanetData, PlanetTarget, AsteroidField, NpcSpawner, RoomRules, RoomSpeed, the singleton markers |
   | `ProjectileExtra` (skeleton) | Blast*, ProxFuse, BlastRadius, ShotFamilyBudget, JamDecision, Jamming, DecoyTarget, BeamState/BeamData |

   The table is a starting point. Move a component between groups when a
   profile says so, and only before many systems use it. An entity without
   a group pays 4–8 bytes for the handle. Queries test the handle first,
   then the field.

5. **Variable-length data: no `Vec` inside a component.** Components stay
   `Copy`. TS Maps and Sets on entities become one of:
   - inline arrays in Map insertion order, with a cap checked loudly at
     load or at insert (or a `spill::List`, which has none);
   - a bitset over a universe known from `Data` (collision types today;
     govt sets);
   - when neither is bounded (Cargo by commodity, LegalRecords by govt,
     Aggression by uuid, ControlBits over every plug-in's bits), a
     World-level pool: `Vec<T>` arenas with `(start, len)` spans in the
     component.

   The snapshot codec writes only the used length in every case.

6. **Entity order and lookup.** `entities` stays in TS insertion order. A
   query is "iterate `entities`, filter on presence", which is the TS
   `inInsertionOrder` query cache. Phase 1 looked uuids up by binary search,
   relying on uuid order = insertion order; the full simulation breaks that
   (re-inserted uuids, named entities and peer ships inserted mid-run), so
   `index_of` now uses (done, `world.rs`):
   - an open-addressing table from uuid to `insertion_order`, with a
     deterministic hash that is never iterated;
   - then a binary search of `entities` by `insertion_order`, which is
     always ascending.

   The table is derived state. Rebuild it after `restore_from` (O(n)) and
   keep it in step on insert and remove. Do not snapshot it.
   `index_of/get/get_mut` keep their signatures. `Uuid::Named(u32)` indexes
   `Data::names`, interned at load (`Data::intern`, idempotent; a genesis
   name gives its `Genesis` uuid); `Data::named` looks one up mid-run and
   panics for a name nobody interned. `IdKind::Other(u8)` indexes
   `Data::id_kinds` (`Data::intern_kind`) for dynamic kinds
   (`bay:<owner>`). `Data` is immutable during a run, so names that only
   appear at run time (peer ships joining) need a World-level append-only
   table when the first such port arrives; it is never rolled back
   because interning is idempotent.

7. **Resources.**
   - The three simulation resources are World fields (`time`, `rng`,
     `id_counter`).
   - Constant-per-room resources go in `Data`, immutable and never
     snapshotted.
   - Machinery (caches, grids, scratch: `CollisionScratch` today) lives
     outside the World and is passed to `step`.
   - A resource the simulation mutates must be a World field and must be in
     the codec. TS has exactly three today; a fourth would be a TS change
     too (`SIMULATION_RESOURCES`).
   - Named singleton entities stay entities, with their data in groups, so
     query order and the hash match TS.

8. **Events.** Unchanged. `World::events` is a FIFO of a `Copy` `Event`
   enum. It is empty between ticks, so it is never in a snapshot (the codec
   asserts this). Keep payloads small. A large payload goes in a side table
   or `Data` and the event carries an index, because the queue's element
   size is the largest variant.

9. **Per-plug-in data.**
   - Static and namespaced: flag-namespace bases per plug-in, writer
     prefixes, which plug-in each resource id came from. All of it is `Data`,
     built at load from the parser's namespaces.
   - Mutable: the NCB control bits, ranks and suppression sets of the
     player. These are bitsets (or pool spans) on the player entity's
     `PlayerState`. The bit layout (offset per plug-in namespace) comes from
     `Data`, so the state is a flat bitset and snapshots and hashes see plain
     bits.

10. **Snapshots** (`crates/sim/src/snapshot.rs`, implemented; see "Rollback
    snapshots" above for numbers).
    - **Header:** time, delta, frame, fixed delta, RNG, id counter, next
      insertion order, entity count, then each group table's length and
      free list.
    - **Each entity:** uuid, insertion order, kind, a u64 presence mask,
      then each present component copied raw (whole payload struct).
    - **Each group the entity has:** inline with its entity: handle, the
      group's mask word, its present fields (ship parts: only the `n` used
      slots of each array).
    - **Exact:** components are byte copies. Free side-table slots and
      the free list are restored as they were. Unused array slots past
      `n` are written back as the constructor's blanks
      (`WeaponSlot::BLANK`, `Outfits::BLANK_SLOT`).
    - **Growth:** each group has its own mask word, written only when
      the entity has the group (done), so encode and decode cost scales
      with the components present, not with the 150 that exist.
    - **Exhaustive by construction:** the encoder destructures `Entity`,
      `Components` and `ShipParts` without `..`, so a new component does
      not compile until it has a mask bit and a codec line. A new field
      inside an existing component needs nothing, because the payload is
      copied whole. `nova_sim rollback` (run by `parity.sh`) checks
      `decode(encode(w)) == w` through `Debug` at every tick, so a
      forgotten decode line fails parity.

11. **The whole-state digest** (`hashSimulationState`; ported in
    `crates/sim/src/digest/`, see "Whole-state digest") hashes, for each
    entity in sorted-uuid order, every serializer-registered TS component
    in component-name order and in its codec-encoded form, plus the three
    resources. What the layout guarantees it:
    - **Every hashed TS component has a Rust home**, even when no Rust
      system reads it. Constant references (ShipData, ProjectileData,
      Animation) are indices into `Data`. Statics TS keeps per entity are
      indices into interned `Data` tables (`WeaponSlot::statics`). Small
      digest-only state is held in its component's home
      (`ShipParts::jamming`, `Blast::origin`, `TurnTo`'s Absent/Null).
      Derived (`skip`) components that TS hashes must be re-derived before
      hashing, as TS does at restore.
    - **Cheap per-entity access.** An encoder is `fn(&View, &mut Sink) ->
      bool`, one per TS component, in the name-sorted
      `digest_components!` table. `View` holds the entity's `&Components`
      and its resolved group entries (`parts`, `status`, `extra`,
      `travel`, `world_entity`: `View::entity` fills them). The digest builds a View once per entity, resolving
      each group handle once (O(1) slot index), so groups add no per-
      component lookup cost. The digest's 425 µs per call at 200 ships in
      wasm, run once per 60 ticks, depends only on that access path, not on
      the snapshot format.
    - **Statics become live.** `Data::static_entities` (the planets and the
      singleton, frozen at genesis) is phase 1's shortcut. Once a ported
      system writes one of them (PlanetTarget, the spawner), it becomes a
      real entity with a `WorldEntityState` group, and its View comes from
      `c` instead of `st`. Done by the travel track for every stage (see
      "Travel stage").
    - **Exactness check for snapshots.** The digest compares every hashed
      component after a rollback (`parity.sh` checks it at every rerun tick,
      natively and in wasm), on top of the snapshot codec's own `Debug`
      roundtrip.

#### Migration path from the phase 1 layout

Status: steps 1–3 are done; step 4 is per domain, in wave 2.

1. Done (branch `experiment/rust-core-layout`): compact snapshots
   (`snapshot.rs`). `World::snapshot_into` / `restore_from` take a
   `Snapshot`. `World::snapshot()` makes a new one. No system code changed.
   `WeaponSlot::BLANK` and `Outfits::BLANK_SLOT` are new constants.
2. Done (branch `experiment/rust-core-groups`): `SlotTable<G>` with
   `alloc/free/get/get_mut` replaces `ship_parts`/`free_parts`; one codec
   mask word per group; the skeleton groups of decision 4 (handles,
   mask bits, digest `View` fields), ready for fields.
3. Done (same branch): `Uuid::Named`, `IdKind::Other` through `Data`'s
   intern tables, and the uuid table (decision 6); `index_of`/`get`/
   `get_mut` keep their signatures, `World::insert` no longer needs uuid
   order and replaces a live uuid in place.
4. When `Components` passes about 800 B or about 40 fields, move the
   domain's components into its group in one commit per group. That commit
   changes `e.c.x` to `w.group(e)?.x` in that domain's systems only.

#### Ownership for wave 2

Each wave-2 track owns the groups (and `events.rs` sections) of its
domain, adds fields only there, and leaves the others' alone, so the
branches merge without conflicts:

| track | owns | shared files it may touch (append only) |
|---|---|---|
| ai | `ShipParts::npc` (exists); `NpcState`/`EscortState` when they outgrow `Npc` (new groups: one table + handle + mask bit each) | `events.rs` ai section |
| combat remainder | `ShipStatus`, `ProjectileExtra` | `events.rs` combat-remainder section |
| ship state | `ShipParts` extensions (Cargo, Fuel, ShipPhysics; Ionization is in `ShipStatus`) and `put_parts`/`get_parts` | `events.rs` ship-state section |
| travel & spawn | `TravelState`, `WorldEntityState`, `Uuid::Named` users (planets, spawner, singletons become live entities) | `events.rs` travel & spawn section |

`Components`, `World`, `snapshot.rs`'s entity codec and the `UuidIndex`
belong to the layout owner: ask before adding a `Components` field or a
new group. A new group is one `opt_group!` block plus one line in each
list that names the existing groups (`grep -rn world_entity
crates/sim/src` shows them all: the World field, `World::new`, `Clone`,
`free_groups`, the `Components` handle, the snapshot mask bit, header
and `Tables`, `verify_roundtrip`, the `View` field), so two tracks adding
groups at once conflict only in those lists.

**Porter API, in short:**
- Add a field to a group: `name: Type,` in its `opt_group!` block
  (`groups.rs`); snapshot codec and `EMPTY` follow. Read it with
  `w.group::<G>(&e.c).and_then(|g| g.name)`, write it with
  `w.group_or_insert::<G>(i).name = Some(x)` (allocates the group on
  first use) or `w.group_mut::<G>(i)`. Then the digest encoder through
  `View` (`v.status`, `v.travel`, ...) and the trace fields.
- `ShipParts` fields: add the field in `components.rs` and a line in
  `put_parts`/`get_parts` (next mask bit).
- Insert an entity mid-run: minted, `let u = w.mint(kind); let i =
  w.insert(u, c);` (kind from `IdKind` or `data.intern_kind(..)` at load);
  named, `let u = data.named("npc spawner"); w.insert(u, c);` after
  `data.intern("npc spawner")` at load. `insert` on a live uuid replaces
  it in place (TS `set`); after `remove`, the same uuid is appended anew.

#### Checklist: adding a component

1. Find its TS definition and its snapshot policy in
   `snapshot_policies.ts`.
   - `share` (immutable): store an index into `Data`, or the value if it
     is small.
   - `skip` (derived): don't hold it unless a system or the hash needs it,
     and say how it is re-derived.
   - Otherwise it is mutable state.
2. Choose its home (decision 4): a `Components` field if most entities of
   the stage have it or it is hot, otherwise its domain's group. One home
   only.
3. Make it `Copy` with no heap: inline arrays with a loud cap, bitsets, or
   pool spans (decision 5). Use `Option` for present/absent and `bool` for
   markers. Use the narrowest exact integer type (indices as u16/u32,
   frames as u16), but keep every TS number that can be fractional or -0
   as f64.
4. **Snapshot codec** (`snapshot.rs`): only for a new `Components` field
   or a `ShipParts` field. A field of an `opt_group!` group needs nothing:
   the macro writes its mask bit and payload. The encoder does not compile
   until you add a `Components`/`ShipParts` field to it. A new field
   inside a component struct that is copied in raw needs nothing in the
   encoder; the structs packed field by field (MovementState, Stat,
   WeaponSlot, WeaponLocal, Npc) are destructured without `..` and do not
   compile until the field is packed. A type compared with a twin needs
   `Same` (`same_struct!`, also exhaustive).
   - Add a `B_*` mask bit (the entity mask is u64: bits 38–63 free).
   - Add a `put_opt!(field, B_X)` line in `put_entity` (or a line in
     `put_parts`) and the matching `opt!(B_X, field)` in `get_entity`, at
     the same position in the order.
   - The payload must be plain bytes: `Copy`, with no references, `Box` or
     `Vec`.
5. **Digest:** if TS serializer-registers it, add an encoder in
   `digest/components.rs` and a line in the sorted `digest_components!`
   table. The encoder reads through `View`; if the component lives in a new
   group, add the group's entry to `View`. Until then,
   `compare_digests.mjs --allow` refuses any scene where TS hashes it.
6. **Trace:** add the fields systems change to `trace_schema.json` and
   `trace_fields.rs`.
7. Run `parity.sh` on every scene. The rollback line checks the snapshot
   roundtrip at every tick. Then run `nova_sim memprobe` on a bench scene
   and note the per-snapshot size in your report if it grew noticeably.

### System order and events

`sim::SYSTEM_ORDERS` lists, per slice stage, the TS system names in the
order the reduced TS world runs them (`SYSTEM_ORDER_FLIGHT`,
`SYSTEM_ORDER_WEAPONS`, `SYSTEM_ORDER_COMBAT`: the full world's order
restricted to the slice), and `sim::step_raw` calls that stage's ports in exactly
that order. The bundle carries the TS `systemNames`; the stage is the one
whose order equals it (`sim::stage_of`) and loading fails if none does, so
adding a system to `slices.json` forces the Rust order to be updated in step.

The TS ECS (nova_ecs world.ts `flush`) is a FIFO event queue: a tick pushes
the StepEvent, which runs every step system in order; events emitted while
handling one are appended and handled after it, each by its handler systems
in system order, per targeted entity in insertion order. `World.events` plus
`drain_events` reproduce that. Mid-step entity insertion/removal is visible
to later systems in the same tick, as in TS. `emitNow` (handled at once,
nested in the emitter: CollisionEvent, DamagedEvent,
ProjectileCollisionEvent) is a direct call to a `now_*` function that runs
the event's handlers in system order; see the `events.rs` doc for how event
targets are resolved (uuid string: once, at dispatch; Entity object: even
after deletion).

### Determinism rules for porters

- All transcendental math through `detmath` (sin, cos, atan2, pow, hypot,
  exp, log ...). It is bit-identical to the TS kernels the simulation
  installs over `Math` (`detmath_diff.mjs`: 302k cases). Never `f64::sin`
  etc. (platform libm), never fast-math, never `mul_add`.
- Keep the TS operation order exactly; floating point is not associative.
  `x ** 2` is `x * x`.
- **Every TS `new Position(x, y)` wraps** both coordinates
  (`math::Position::new`: `((n + 1e4) mod 2e4) - 1e4`), which is not the
  identity for in-range values: it rounds to the precision of numbers near
  1e4. `Position.add/subtract` return wrapped Positions (TS `factory`).
  Use `math::Position` wherever the TS has a Position, `Vec2` where it has a
  plain Vector.
- `Angle::new` keeps the TS fast path (in-range values untouched).
- JS semantics: `Math.min/max` (NaN, -0) = `detmath::js_min/js_max`;
  `|0`, `&` = `detmath::to_int32`; `%` = `detmath::js_rem`; Map iteration =
  insertion order (use Vec, never HashMap iteration in state); sorts are the
  installed stable merge sort with comparator results clamped to
  {-1, 0, 1} (port `deterministicSort` if a sort is needed); `undefined`
  vs absent vs null matters when the TS checks `=== undefined`.
- RNG draws (`world.rng`) must happen in the same order and count as in TS,
  including draws whose result is discarded.

### Inputs

`ts_harness/record_inputs.mjs` records a scene's inputs once (seeded);
both engines replay the file. `frames[k][i] = [turn, thrust, primary,
secondary, target]` for ship `i` is applied before step `k + 1`:
`MovementState.turning = turn`, `.accelerating = thrust`; every
`WeaponsState` entry's `firing = (fireGroup === 'secondary' ? secondary :
primary)`; `TargetComponent.target = ships[target]` or undefined (-1). TS:
`scene_world.mjs applyInputs`; Rust: `sim::inputs::apply_inputs`. A ship that
no longer exists is skipped.
Players' inputs are a separate list, `records`: see "Player scenes and inputs". The engine takes them as TS's wire codec
hands them on (NO_PANIC.md "What the caller does").
A scene ship may carry `script: [{from, to, input: [turn, thrust, primary,
secondary, target]}]`: on ticks `from <= k < to` that input replaces the
rolled one (the PRNG is drawn exactly as without the script), for duels
that must happen at a fixed time.

### Trace format

One JSON line per tick (tick 0 = genesis):
`{"tick", "g": {time, delta_s, delta_ms, frame, rng, ids}, "e": [{"id", "k", "f": {path: value}}]}`.
Numbers are the 16-hex-digit bit pattern of the f64 (bit-exact compare);
booleans and strings as is; null for absent. Entities appear in world
(insertion) order, so order divergence is caught too. Which entities and
fields are traced is `trace_schema.json`: TS paths like
`MovementState.position.x` or `WeaponsComponent[*].lastFired` (expanded per
Map key). TS extracts them generically (`scene_world.mjs entityFields`); Rust
writes them in `trace_fields.rs`. Absent and null compare equal.

### Adding a system (checklist)

1. Add its TS name to the right stage in `slices.json` (and any Provide
   systems it depends on). Check the TS world still behaves (the TS trace
   for the scene should match the full world on the traced fields, where
   applicable): `node ts_harness/run_scene.mjs <scene> <inputs> <out> --mode
   full [--drop SystemA,SystemB]` writes the full world's trace (minus the
   dropped systems, e.g. the collision systems of a stage that has none),
   and `node ts_harness/compare_full.mjs <out>/ts_trace.jsonl
   <out>/ts_full_trace.jsonl` compares every traced entity field.
2. Port it into `crates/sim/src/systems/`, add the call to `sim::step_raw` and
   its name to `SYSTEM_ORDER` at the position the bundle's `systemOrder`
   shows.
3. Add the state it changes to `trace_schema.json` and `trace_fields.rs`.
4. **Digest:** if the TS Serializer registers a component the port adds to
   an entity (`node ts_harness/digest_kinds.mjs` lists the registered ones
   and their codec kinds; `digest_survey.mjs <scene> <inputs>` lists what a
   scene hashes), add its encoder to `crates/sim/src/digest/components.rs`:
   one function plus one line in the sorted `digest_components!` table.
   Until then `parity.sh` stops with `DIGEST REFUSED: TS component X ...`.
   State a TS component holds but no system of the slice writes still
   needs holding somewhere for the digest (see `WeaponStateStatic`,
   `ShipParts::jamming`, `TurnTo`'s Absent vs Null).
5. `parity.sh` every scene: TS = native = wasm on the trace and the digest,
   rollback OK, and the coverage line shows the new fields changing.

### Whole-state digest (`crates/sim/src/digest/`)

A bit-exact port of nova `hashSimulationState` (simulation_digest.ts):
nova_ecs `hashSimulation` = `hashWorld` (world_hash.ts) combined with the
SIMULATION_DIGEST_RESOURCES (time, random, idFactory), PEER_LOCAL_COMPONENTS
(PlayerShipSelector) excluded. The trace covers chosen fields; the digest
covers every component the TS Serializer registers on every entity, so it
also checks state the trace does not (WeaponState statics, JammingComponent,
`turnTo: null` vs absent, entity names, the planets and the singleton).

What the TS hashes (details in `digest/mod.rs`): 32-bit FNV-1a over a
tagged structural encoding (numbers as their f64 bytes, strings as UTF-16
length + code units, object keys sorted with undefined skipped, Maps as
`[key, value][]` in insertion order); only serializer-REGISTERED components
(WeaponsComponent, hulls, BlastComponent, GuidanceComponent, ... are not),
each in its codec-encoded form; per entity `name, count, (componentName,
value)*` in component-name order; entities combined in sorted-uuid order;
then the three resources. Nothing host-specific: Map order is insertion
order, property order is sorted away, numbers are hashed by bits. One
identity subtlety: AnimationComponent encodes as the `{owner, id}` of the
first cached record holding that Animation object (each record has its own,
so it is the entity's own shïp/wëap).

- **Coverage:** every component the TS hashes in the five scenes: ships
  (AnimationComponent, Armor, DeathAIComponent, DisabledComponent,
  JammingComponent, MovementPhysics, MovementState, OutfitsStateComponent,
  ProjectileFireTime, Shield, Ship, ShipData, TargetComponent,
  WeaponsStateComponent), projectiles (+ FiringGroup, JamDecisionComponent,
  Owner, Projectile, ProjectileData, Source, VulnerableToPD), blasts, the
  planets (MultiplayerData, Planet, PlanetData) and the singleton. No gap:
  the full TS digest is reproduced (`digest_kinds.mjs` lists the 115
  registered components the slice never creates).
- **Encoders:** `digest/components.rs`, one function per component and one
  line in the sorted `digest_components!` table. `nova_sim
  digest-components` prints the table; `compare_digests.mjs --allow`
  refuses (exit 1, naming the component and the first entity) a TS digest
  that hashes a component not in it, before comparing anything.
- **Statics:** the bundle carries the planets, the singleton and the npc
  spawner (`statics`); since the travel track they load as live
  `Kind::World` entities in every stage (`travel::load_world_entities`,
  README "Travel stage"), hashed like any other entity. One with a
  component the loader does not know fails to load.
- **State held only for the digest:** `WeaponSlot::statics` ->
  `Data::weapon_state_statics` (reach, subReach, suicideReach, turreted,
  ammoOutfits, as each ship says it; the reach that a ship fights by is
  read from there too, `Data::reach_of`; unknown WeaponState keys fail to
  load), `ShipParts::jamming`, `Blast::origin` (the blast's entity name),
  `MovementState::turn_to: TurnTo` (Absent / Null / Angle: a new shot and
  DisabledMovementSystem write `null`, a blast has no key), shïp and wëap
  names in `Data`.
- **Diagnostics:** on a mismatch `compare_digests.mjs` prints the first
  differing checkpoint and nova_ecs `diffSimulationHashes`' list (which
  resources / entities differ), and with `--diagnose` re-derives both
  sides' token streams at that tick (TS: `digest.mjs digestTokens`, which
  `run_scene.mjs` checks reproduces the real digest at every checkpoint;
  Rust: `nova_sim digest-tokens`) and prints the first differing value of
  each differing component.
- **Mismatch test:** `rust/digest_perturb.sh rust/scenes/combat.json [T]`
  runs native with `--perturb-digest T` (TEST ONLY: ship0's
  JammingComponent[0] += 1 ulp, a value the trace does not cover) and
  passes only if the trace still matches while the digest diverges at the
  next checkpoint, naming ship0 and JammingComponent.
- **Cost:** entity encodings go into a u16 buffer of FNV inputs, hashed
  four entities at a time in interleaved lanes (one FNV chain is bound by
  its dependent multiply latency). bench200 end state (625 entities):
  native 249 µs, wasm (Node) 425 µs, TS `hashSimulationState` 1205 µs per
  call (`node bench/digest_cost.mjs`, `nova_sim digestbench`).
- **Entry points:** `sim::digest::digest` (u32), `digest_full`,
  `digest_line` (parity JSON), wasm `digest()` / `digest_line(tick)`,
  `nova_sim run --digest <out> [--digest-every N]`.

### Collision module (`crates/sim/src/collision/`)

A self-contained port of nova `core/collisions_plugin.ts` +
`core/hull_narrowphase.ts` + the SAT.js 0.9 tests they call, wired into
`sim::step_raw` by the combat stage (`systems/combat.rs`). It is proven bit-exact by
`node ts_harness/collision_diff.mjs $CARGO_TARGET_DIR/release/nova_sim [cases] [seed]`
(default 4000 cases), which calls the TS functions on the synthetic set's real
hulls and compares with `nova_sim collision <cases.json> <out>`.

| file | TS |
|---|---|
| `template.rs` | `getSpriteSheetHullTemplate`, SAT `Polygon.setPoints` duplicate removal, `boxDecides` |
| `hull.rs` | `Hull`/`CompositeHull`/`MultiFrameHull` posing, `poseHullFromMovement`, `getFrameAndAngle`, `turnShapes`, `recalcEdges`, `shapeBoxes` |
| `narrow.rs` | `Hull.collides`, `boxesApart`, `polygonsTouch`, SAT `testPolygonCircle`/`testCirclePolygon`/`testCircleCircle` |
| `swept.rs` | `CIRCLE_POINTS`, `worldVertices`, `sweptVerticesTime`, `sweptHullTime` |
| `strips.rs` | stands in for `CollisionSpatialGrid`: per axis, 64 px strips with one bit per hitbox; a query ANDs its x and y strips. Returns a superset, as the TS grid does; the exact box test follows |
| `types.rs` | `collisionTypeMask`, `aHitsB` (type sets as a bitset; custom types interned) |
| `find.rs` | `findCollisions`, `CollisionSystem.step` (rows in, CollisionEvent emits out), `insertHitboxIntoScratch`, `queryHurtboxAgainstHitboxes`, `finalizeChosenPairs` |

**State.** Every TS hull cache (active frame, rotated polygons, edges,
boxes, memo keys) is a pure function of (template, frame, angle, position),
so a World component holds only `Hull { shape, pose }` (`Copy`): the
template index or circle radius plus the stamped pose. Posed geometry is
computed lazily per call into `CollisionScratch` (strips, posed shapes,
chosen pairs, input rows), which lives OUTSIDE the World, is reset at the
start of every call, and needs no snapshot. Only the posed sheet hulls stay
(`pose_cached`), and only for the same `Templates::id`: another bundle's
templates have the same indices. `node ts_harness/two_bundles.mjs <nova_sim>
<sim_wasm.wasm> <parity outDir>` (scenes `combat`, `beams`) runs two bundles
in one instance, one after the other and in turns, against fresh ones (`apart.mjs` the rooms of one data set,
on one set of tables). Reuse one instance and the pass
allocates nothing once its buffers have grown. Hull templates are `Data`
(`Data::hulls`), loaded from the bundle's `hulls.spriteSheets` section
(sprite sheet id -> raw hulls, written by `scene_world.mjs makeBundle`),
or derived from the game data files (`HullData::from_sheets`, see
"Bundle-free hulls").
Animation frame ranges stay in `gameData` (`AnimFrames::from_json` of
`animation.images.baseImage.frames`).

**Pair order** depends only on the candidate SET (TS keeps the smaller
initiator per unordered pair, then sorts by time, initiator, receiver), not
on broad-phase order. Ids are generic: pass a comparator that orders them
as the TS uuid STRINGS (`Data::uuid_cmp`; "ship10" < "ship2").

**Unsupported, fails loudly:** an out-of-range or NaN animation frame
panics (TS warns and keeps the previous frame, which depends on history).
Hull kinds other than sprite-sheet MultiFrameHulls and centered circles
(beam polygons, asteroid and ship-explosion hulls, offset circles) cannot
be represented.

Wired in the combat stage (below); the TS read/write sets of the collision
systems are in the `systems/combat.rs` doc comments.

### Weapons stage

`slices.json` `weapons` = flight + what ships need to fire and projectiles
need to live; scenes `guns.json` (the pass scene: shïps 128/129, wëap 128
blaster + wëap 129 guided Harrier with ammo), `guns_seam.json` (the same
astride the torus seam), `turret.json` (shïp 132, wëap 131 projectile turret
with a rear-blind hull). No collisions: shots fly, home, expire. On every
scene the reduced TS world equals the full world with `CollisionSystem`,
`ProjectileProximityFuseSystem` (no collisions) and `ShipShieldProvider`,
`ShipArmorProvider`, `ShieldRecharge`, `ArmorRecharge` (the traced Shield /
Armor, which only damage changes) dropped, on every traced field, every tick.

| TS system | Rust | why it is in the slice |
|---|---|---|
| ShipAnimationProvider, ShipTaretComponentProvider, WeaponsComponentProvider | assert only | complete genesis ships (AnimationComponent for exit points, TargetComponent, WeaponsComponent) |
| CreateTimeProvider | ported | stamps each new shot's CreateTime (lifespan clock) the tick after it is fired |
| ProjectileLifespanSystem | ported | expiry (fireSubs with no submunitions, delete) |
| WeaponsSystem (+ fireFromEntity, getNextExitpoint, ProjectileWeaponEntry.fire) | ported | reload/burst, ammo, exit points, inaccuracy draw, spawn |
| MissileJammingSystem | ported ('track' decision) | 6 RNG draws per new targeted missile |
| ProjectileGuidanceSystem | ported ('simple' mode) | missile homing (turnTo) |
| OutfitWeaponProvider, DisableCreditSystem, JammingProvider | no-ops (asserted) | were ordering pins (the reduced sort put MissileJamming/Guidance BEFORE WeaponsSystem); `reduceWorld` now keeps the full order, so the combat slice drops them |

Left out although the full world runs them on these entities: the collision
and damage systems (next stage); ProjectileExplodeSystem/ProjectileBlastSystem
(only react to expiry for detonate-on-expiry wëaps, refused); ShipFuelProvider
/FuelRecharge (no energy ammo; refused); Shield/ArmorRecharge (PD-vulnerable
shots with recharge refused); ShipPointDefenseVulnerability (marker read only
by point defense); TargetRemovedSystem (nothing targets a shot, ships never
die here); ProjectileAnimationProvider and the hull providers (read only by
collisions); the AI/control systems (puppets).

**Exclusive wëaps** (Flags3 0x0020), in every stage: `weapons_system` looks once, before a
ship's wëaps get their turn, for the first exclusive one that is firing or reloading
(`is_exclusive_locking`); one that fires in the pass takes over. None of the ship's
others fires meanwhile, point defense included. Which of several is named does not matter: all of
them are reloading, so none could fire. The look is skipped if no wëap of the bundle is
exclusive (`Data::any_exclusive`; whatever comes in later mounts wëaps of the bundle).
Scenes `exclusive`, `exclusive_two`, `player_exclusive`; soak
`--exclusive`, counted by `ts_harness/exclusive_coverage.mjs`.

**Freefall bombs** (Guidance 5), in every stage. No system of the TS simulation names
them, so they take each rule's default branch: launched along the hull's heading (no aim, no
quadrants, no blind spots, no target needed; an armed stellar aims its own like any other) from the
exit points of their class, at the firer's velocity plus Speed; inaccuracy always drawn, fixed angle or
not; never steered, jammed or thrust; fuse, blast, expiry and hits as other shots. An
NPC drops one whenever its target is within reach, whatever the bearing
(`npc::weapon_bears`), no miner shoots at a rock with one, an escort in formation holds it. As a
submunition it gets none of the parent's velocity (only a rocket does). Scenes `bombs`,
`bombs_spawned`, `bomb_miners`, `player_bombs`; soak `--bombs`, counted by
`ts_harness/bomb_coverage.mjs`.

**Wëaps that are not ported are refused** on every ship that can come into a
room, by one check: `scene::check_ship_weapons` (`validate_weapon` on what it
mounts, on every submunition of that, and on all its bays' fighters mount).
`scene::check_weapons` puts everything through it once the bundle is loaded.
Genesis ships and stellars, the spawn templates (düdes, flëts, përs,
reinforcement and defence fleets) and what a boarded përs gives are the bundle's: an
error at load. What an input brings (a mission's ship, an entrant) is refused
when the input comes: that one input is dropped, and `InputLog::apply` returns it with the reason (in wasm
`dropped_count` and `dropped`; NO_PANIC.md "Refused in mid-room").

`node ts_harness/weapon_refusals.mjs <nova_sim> <sim_wasm.wasm> <parity outDir of
pilot_derelicts> <of ai2_stellar_guns>` tries every kind on every way in, native and
wasm; `nova_sim refusals <bundle> <inputs>` plays the log beside itself without the inputs it
drops, and wants the same trace, digest and state before and after every step, but for the ships that the
room remembers it turned away (`World::turned_away`).

Refused in the weapons stage: non-projectile wëaps (beams, bays), point defense,
destroy-ship-when-firing, can't-fire-while-ionized, submunitions,
detonate-on-expiry, jam vulnerabilities or seeker flags on a
guided wëap, PD-vulnerable shots with recharge; a non-'simple' missile
guidance mode; and genesis ships carrying ControlledBy, Npc, Owner,
FiringGroup, Govt, Disabled, FoldState, Exploding, CloakActive, IsIonized,
JumpSequence, DamageAttribution (`scene::UNSUPPORTED_GENESIS`).

ShipPhysicsComponent is held in every stage since the ship stage
(`ShipParts::ship_physics`): spending a round of an oütf with physics
re-derives it (`refreshAfterSpend`, see "Ship stage"). Energy (fuel) ammo is
no longer refused; without a FuelComponent (every stage before ship) such a
wëap never fires, exactly as in TS (`hasAmmo` reads fuel 0).
### Data parser (`crates/resource_fork`, `crates/novaparse`)

A plain-Rust port of the part of `packages/novaparse` that produces every
record type the simulation reads, proven equal to the TS parser by a
differential test. The simulation's types are
`SimulationGameDataResources` (nova `client/gamedata/simulation_game_data.ts`):
Ship, Weapon, Outfit, Asteroid, Planet, System, Govt, Dude, Fleet, Junk,
Oops, Mission, Pers, Cron, PlayerStart, Rank and SpriteSheet. All are
ported, plus NovaParse's `controlBitNamespaces`.

```
nova_sim parse <root> <out.json> [--no-plugins] [--no-sprite-sheets] [--verbose] [--bench N] [--hull-bench N]
rust/parser_diff.sh [root] [--no-plugins] [--no-sprite-sheets] [--bench N] [--hull-bench N] [--show N] [--keep dir]
```

`<root>` is Nova_Data-shaped (`Nova Files/` + optional `Plug-ins/`). The
output is `{"Ship":{id:record}, "Weapon":{...}, "Outfit":{...},
<the other types in novaparse::OTHER_TYPES order>, "controlBitNamespaces":
{...}}`, ids sorted, records in the same normalised JSON form as the scene
bundle's `gameData` (`scene_world.mjs` `jsonSafe`). A record whose TS
`get()` would reject is `{"__error": message}`. `--bench N` reloads and
reparses N times in-process and prints the median. `"SpriteSheet"` (every
rlëD's `{id, name, prefix, writerPrefix, hulls}`) is in the output unless
`--no-sprite-sheets` (it is the costly part); `--hull-bench N` times its
generation alone on an id space loaded once.

`parser_diff.sh` builds the native and wasm parsers and runs
`ts_harness/parser_diff.mjs`. The TS side is exactly what the simulation
reads: `makeSyntheticGameData(root)` (NovaParse behind a GameDataAggregator
whose first source is `FilesystemData(packages/nova/objects)`, as the game
server builds it). Every id of `ids.X` goes through `data.X.get(id)` for
each type, and `controlBitNamespaces` is read from the aggregator. The
comparison is deep: the same id sets, the same key sets at every level,
arrays in order, numbers by `Object.is` (bit-exact, `-0 != 0`). The wasm
build must give byte-identical JSON to the native binary. The script exits
1 on any difference. SpriteSheet hulls are compared as the TS holds them in
memory, -0 included: the other records go through JSON.stringify (the
bundle's normalisation), which would turn the hulls' -0 into 0
(`normaliseSheet`).

**Who owns what around the parser.**

- **The `objects/` FilesystemData layer belongs to the TS harness.** It
  holds only Cicn / CicnImage / StatusBar / TargetCorners, so for the
  ported types the aggregator passes NovaParse's records straight through.
  The Rust parser does not read `objects/`.
- **Built-in weapon outfits are emitted by both sides.** These are the
  `<weapon>:builtInWeapon` / `:builtInAmmo` records. They are not in
  `ids.Outfit`, but ships reference them and the simulation reads them
  through `data.Outfit.get`. Both sides emit exactly the ones some ship
  references.

To run the flight scene on Rust-parsed data,
`ts_harness/rust_gamedata_bundle.mjs <bundle> <parsed.json> <out>` swaps a
scene bundle's `gameData` for `nova_sim parse` output (it reads only
Ship/Weapon/Outfit); then `nova_sim run` / `rollback` as usual.

**TS ported** (same names, snake_case):
- **resource_fork** `parse.ts`: the read side, including `.rez` and
  decode_macroman. The `struct.ts` / `write.ts` write side is not ported.
- **novaparse loading:** `nova_parse.ts` load order, `read_nova_file.ts`,
  `id_space_handler.ts`, `flag_namespace.ts`, `ncb_namespace.ts` (including
  the `data` export, `controlBitNamespaces`), `not_data_names.ts`,
  `posix_path.ts` / node `path`, `data_source.ts`. The data source is the
  filesystem natively, or in-memory data forks in wasm.
- **Resource constructors** (`resources.rs`): `reader.ts` (incl. `pstring`);
  the shïp, oütf, wëap, shän, rlëD (header only), spïn, bööm, dësc, gövt,
  crön, mïsn, ränk, röid, düde, flët, jünk, öops, përs, spöb, sÿst, chär and
  STR# resources in full; nëbu's NCB fields; ïntf, PICT and snd for their
  existence only.
- **Parsers:** `base_parse.ts`, `ship_parse.ts`, `shan_parse.ts` (the
  fields Ship reads), `weapon_parse.ts`, `outfit_parse.ts`,
  `built_in_weapon_outfit.ts`, `resource_id_not_found.ts` (the non-strict
  warning); and in `records.rs`: `asteroid_parse.ts`, `planet_parse.ts`
  (incl. `decodeDefenseCount`), `system_parse.ts` with NovaParse's
  `makeSystemBacklinkMap`, `govt_parse.ts`, `dude_parse.ts`,
  `fleet_parse.ts`, `junk_parse.ts`, `oops_parse.ts`, `misn_parse.ts`,
  `pers_parse.ts`, `cron_parse.ts`, `char_parse.ts` (with novadatainterface
  `parseCommodityBasePrices`) and `rank_parse.ts`. Flag sets the TS prints
  with `bigint.toString()` are decimal (`BigBits::to_dec`), the oütf/shïp
  ones hex as before.

- **SpriteSheet** (the collision hulls; `rled.rs`, `hull.rs`,
  `sprite_sheet.rs`): `rled_resource.ts` `frames` reduced to opacity masks
  (every pixel the decoder writes has alpha 0xFF and `pngMask` is alpha ===
  255, so the colours are not computed; out-of-range typed-array stores
  dropped, int32 offsets, DataView RangeErrors, the depth check on
  transparent runs, unknown opcodes skipped); `hull/trace_outline.ts`
  (`traceOutline`, `simplifyPolygon`); `hull/convex_decomposition.ts`
  (`decomposePolygon`, `convexHull` and helpers); the hull half of
  `sprite_sheet_multi_parse.ts` (`makeHulls`, `makeHull`,
  `makeConvexHull`, `unionMask`, `getDefaultConvexHull`);
  `hull_overlay_map.ts` (`makeHullOverlayMap`,
  `overlayFramesForBaseFrame`); NovaParse `getHullOverlay` and
  `getSpriteSheetData`, and the hulls view of `sprite_sheet_views.ts`
  (decode, overlay, `makeHulls`; a base or overlay decode that throws
  fails the record, a missing overlay rlëD warns). Float rules:
  `Math.hypot` is `detmath::hypot` (V8's two-argument hypot is the same
  computation: its Kahan sum of two squares is the plain sum, so TS hulls
  do not depend on whether `installDeterministicMath` ran);
  `Math.min/max` are `js_min/js_max` (signed zeros); sorts are stable with
  comparators equivalent to the TS ones; -0 is kept. Not ported: the
  frame table, PNG packing/encoding and the off-thread converter
  (`SpriteSheetConverter`, which computes the same hulls).

**Exclusions** (none silent):
- Renderer / landed-UI only: PICT and PictImage, CicnImage, PpatImage,
  SpriteSheetImage / SpriteSheetFrames (rlëD/rlë8 pixels), SoundFile (snd),
  StatusBar (ïntf), Explosion (bööm), StringTable (STR#), Description
  (dësc), InterfaceColors / TitleScreen (cölr), Nebula (nëbu), Dialog
  (DITL), Cicn and TargetCorners, and SpriteSheetImage /
  SpriteSheetFrames (the packed sheet and its frame table). The parsers above read STR#, dësc,
  bööm, ïntf, PICT and snd resources wherever a sim record embeds them.
- `data_fingerprint`, `data_manifest`, `pilot` and `plugin_kit`.
- Besides SpriteSheet's hulls, the only image-derived data the records use
  is rlëD header data, ported as header reads with no pixel decoding:
  - the frame width (Ship `spriteFrameWidth`) and frame size (Planet
    `spriteFrameSize`);
  - the frame count (weapon and asteroid animation frames);
  - the rlëD/PICT ids that exist.

**Unsupported data** fails the same way the TS does. These cases are ported
from the TS behaviour, not added:
- A resource constructor that throws drops the resource.
- A missing reference warns and falls back (the TS `console.warn` soft
  references and `resourceIDNotFoundWarn` both go to `--verbose`).
- An unknown guidance code, a missing base image, a flët without a lead
  ship, a përs without a ship, a truncated rlëD frame count, or an
  unallocated plug-in flag bit makes that record `__error`.
- A prefix conflict or a fatal file read stops the load.

The Rust port adds no new failure modes. Its two `panic!` / `unreachable!`
sites are internal invariants (a numeric ModType always carries a number,
and outfit counts are always numbers), not data paths.

**Synthetic coverage.** The synthetic set holds at least one record of
every ported type. crön and öops were added for this port (`CRONS`,
`OOPSES` in novaparse `src/synthetic/universe.ts`, plus STR# 7200/7201);
both are built never to fire (the crön's dates end before the scenario
starts; the öops have Freq 0), so the TS simulation on the synthetic set
behaves as before. `crates/novaparse/tests/synthetic.rs` pins the counts.

### Bundle-free hulls (`crates/scene_hulls`)

A scene can take its hull templates from the game data files instead of
the bundle: the bundle then has no `hulls.spriteSheets`, and the loader
derives the templates with the Rust SpriteSheet port for exactly the sheets
`makeBundle` would have written (the base image sheet of every Ship and
Weapon in `gameData`), in `HullData::from_json`'s key order, so template
indices match the bundle path.

- `sim::scene::load_bundle_with(text, Some(hulls))` is the seam
  (`load_bundle` = `load_bundle_with(text, None)`). Exactly one source must
  be there: a bundle with no hulls and none given is refused, and so is
  one with both.
- `scene_hulls::load_bundle(text, source, root, plugins)`, `load_tables` likewise,
  and `scene_hulls::derive(gameData, ...)`.
- Native: every `nova_sim` command that loads a bundle takes
  `--hulls-root <root>` [`--hulls-no-plugins`].
- Wasm: `sim_wasm` built with `--features derive_hulls` adds
  `add_data_file`, `load_bundle_derive_hulls` and `load_tables_derive_hulls` (`wasm_engine.mjs
  loadBundleDeriveHulls`, `run_wasm.mjs --hulls-root`). The feature is off
  by default because it links the parser in (0.66 → 1.2 MB), so the
  benchmark artifact is unchanged.
- `HULLS=rust rust/parity.sh <scene>` strips `hulls.spriteSheets` from
  the TS bundle and runs every Rust check (native, wasm, rollback) on that
  bundle with `--hulls-root` (the synthetic set; `HULLS_ROOT` overrides).
  It first runs `nova_sim hulls-check`, which compares the bundle's
  templates with the derived ones field by field. The only difference is
  the sign of zero: the TS bundle writer's `JSON.stringify` writes the
  hulls' -0 as 0, while the TS simulation reads them in memory with -0
  kept, as the derived templates do (combat: 43 of 2531 numbers). The
  traces and digests do not see it either way.

What a TS-free scene build still takes from the bundle (not built):
- **genesis entities**: ship construction (`makeShip`, `completeEntity`,
  the `Provide` systems' first step), scene placement, NPC insertion
  (`insertNpc`: AI components, govt), and their uuid names;
- **world state at genesis**: time, RNG state (`RandomResource`), id
  counter (`IdFactoryResource`), `fixedDeltaMs`;
- **`systemOrder`**: the reduced world's TS system names (the stage check);
- **`gameData`** in the bundle's form: Ship/Weapon/Outfit/Govt. The Rust
  parser already produces them (`rust_gamedata_bundle.mjs` swaps them in),
  so only the plumbing is missing;
- **`statics`**: the planets and the singleton entity (static components);
- **`rules`**: the engine limits of both `limits` rules (`rules.limits`, TS's own `ENGINE_LIMITS`; which
  one is in force the 'room rules' entity says, and it may change: `sim::rules`) and the missile guidance
  mode (`MissileGuidanceResource`);
- **scene/system/instance ids** (`scene`, `system`, `instance`).

### Combat stage

`slices.json` `combat` = weapons + collisions wired to their consumers:
hits, damage, knockback, recharge, disable, death. Scene `combat.json`
(1600 ticks, 11 ships): a random melee (shïps 128/129/133) where shields and
armour drop, missiles hit and blast, and ships explode and are removed; a
scripted duel where a blaster corsair disables a passive skiff, which then
drifts disabled until a stray missile kills it; and a scripted missile at a
passive corsair whose blast splashes a bystander mote. The reduced TS world
equals the FULL world (nothing dropped) on every traced field, every tick.
Code: `systems/combat.rs` (ports), `events.rs` (event layer).

| TS system | Rust | why it is in the slice |
|---|---|---|
| ProjectileAnimationProvider | ported | a missile's hull pose uses its 36 animation frames |
| HitboxProvider, ProjectileHurtboxProvider | ported | hull on a PD-vulnerable shot (second tick), hurtbox on every shot (its fire tick) |
| UpdateHitboxHullSystem, UpdateHurtboxHullSystem | ported | hull posing |
| CollisionSystem | ported (`crate::collision`) | finds all pairs, then emits-now CollisionEvents |
| ShipCollisionInteractionProvider | assert only | genesis ships have it |
| ProjectileCollisionSystem | ported | hit rules (firing-group immunity, disabled-cancels-immunity, hit types), decay, DamagedEvent, detonation |
| ProjectileProximityFuseSystem | ported (`near_index.rs` and the collision pass's strips in place of its `ToroidalGrid`) | the Harrier's prox radius 12 |
| ProjectileExplodeSystem, ProjectileBlastSystem | ported | a missile with a blast radius spawns a blast entity |
| BlastCollisionSystem, BlastEndSystem | ported | blast splash on bystanders (the struck ship is ignored), the one-tick blast lifetime |
| DamageSystem, KnockbackSystem | ported | shield/armour damage, pass-through, shield floor, nonLethal/disableOnly floors, ZeroArmorEvent; velocity kick by mass |
| ShipShieldProvider, ShipArmorProvider | assert only | genesis ships have Shield/Armor |
| ShieldRecharge, ArmorRecharge | ported | recharge, suspended while disabled or exploding |
| ShipDisableSystem, DisabledMovementSystem | ported | disable at armour <= disableArmorFraction·max; the disabled coast |
| ShipZeroArmorSystem, ExplodingFinishedSystem, ExplodingClearedSystem, DeathAISystem | ported | ExplodingComponent at zero armour, DeathEvent after deathDelay, removal |
| ShipExplosionBlastSystem | ported, zero-damage only | a dying ship spawns a shipExplosion blast; for every synthetic ship (< 100 t) its damage and knockback are 0 (see below) |
| DropExplodingTarget, TargetRemovedSystem | ported | targets on exploding/removed ships are cleared (DeleteEvent) |

Left out although the full world runs them: RepairProvider (RepairComponent
comes from completeEntity at genesis; its `update` on OutfitsState never
fires; repair systems work since the ship stage, through ShipDisableSystem's
ship-track hooks);
ShipPointDefenseVulnerability (a point-defense aim marker only);
ProjectileDeathSystem (nothing in the slice damages a projectile: point
defense is refused); the weapons stage's three ordering pins (not needed
now that `reduceWorld` keeps the order); the damage-attribution and
combat-rating systems (no traced effect: kill credit, legal records). Dropping
each kept system from the full world was checked to change the trace in
this scene (prox fuse, both blast spawns, BlastCollision, BlastEnd,
knockback, DropExplodingTarget, ...).

**Ship explosions.** The blast's reach is `2·(25.5 + 0.037·mass)`; its damage
and knockback are zero below 100 t (ship_explosion_plugin.ts). The Rust port
spawns the blast entity (traced: the id counter and entity set match) but
builds no polygon hurtbox: with zero damage and knockback, every
BlastCollision handling of it has no observable effect. It asserts that, and
a genesis ship of 100 t or more panics at load (`check_combat_genesis`).

**Unsupported, panics at load or on reaching it:** beams and bays (every
stage; Lance wëap 130 on shïp 130 is refused, not ported), ionization,
negative knockback (tractor beams), genesis entities with
ImmuneToPlayer, StellarDefender, Ionization, a HurtboxHull, Asteroid,
DecoyTarget, VulnerableToPD or ShipExplosion
(`scene::UNSUPPORTED_GENESIS_COMBAT`), a ship whose explosion
would deal damage, a proximity-fused point-defense shot. Combat-stage ships
must have Shield/Armor, a hitbox, CollisionVulnerability, animation frames
and DeathAIComponent.

### AI slice (`ai` stage)

`slices.json` `ai` = combat + NpcAggressionSystem, NpcDecisionSystem,
NpcSteeringSystem, NpcFireControlSystem: NPC warships (AI type 3) pick a
target among hostiles, steer at it, fire, retarget when it dies, take up a
fight when they or an allied ship are attacked, and patrol when there is
nothing to fight. The order (`sim::SYSTEM_ORDER_AI`) is the combat order with
NpcAggressionSystem after KnockbackSystem (a DamagedEvent handler, called
from `combat::now_damaged`) and the three step systems between
DropExplodingTarget and ShipDisableSystem. Code: `systems/npc.rs`; small
hooks in `weapons.rs` (per-weapon AI target, FiringGroup govt,
provokeGuidedLock), `combat.rs` (same-govt projectile immunity, the
aggression hook), `movement.rs` (a `turnTo` that names a target uuid).

| TS | Rust | what of it |
|---|---|---|
| NpcDecisionSystem (npc_decision.ts) | ported, AI 3 branch | think clock (`nextDecision`, gövt SkillMult), the departure roll (`departAt`, one draw), forgetting a vanished aggressor, the hostile scan (govt disposition incl. the xenophobe clause, disabled ships for an armed warship, a plunderer's finish-the-hulk rule), engage range 6000, retaliation, MaxOdds with shield-weighted strength, `chooseNearest` (uuid-string tie-break), engage / disengage, patrol waypoints (two draws, wrap-aware arrival) |
| NpcAggressionSystem (npc_targeting.ts) | ported | `responsibleShip` (firing group, owner, Source chain), `aimedAt`, `provoke`, own-govt and allied warships taking the attack up (allied_defenders.ts, 20 s delay for allies) |
| NpcSteeringSystem (npc_steering.ts) | ported: 'attack' (no standoff hull) and 'patrol' (`steerArrive`, inertial) | `updateNpcCloak` is a no-op without a cloak or formation |
| NpcFireControlSystem (npc_fire_control.ts) | ported | `npcWeaponReaches`, `npcWeaponBears`; writes `WeaponState.target`, which WeaponsSystem now prefers to the ship's lock (`fireFromEntity` `weaponTarget`) |
| flock.ts `provokeGuidedLock` | ported (from `fire_projectile`) | a guided lock makes the victim NPC's aggressor the shooter and thinks now; the write is queued until WeaponsSystem ends (`flush_guided_locks`: the ship parts are out of the World during that loop and nothing in it reads NpcComponent) |
| firing_group.ts same-govt clause | ported | a projectile passes through every ship of its firer's gövt (disabled or not); blasts carry the govt but ignore it |

NPCs are built by the engine's own path: `scene.npcs` entries go through
`makeNpcShip` → `loadEntityGameData` → `insertNpc` (scene_world.mjs), i.e.
what `spawnNpc` does with a scene uuid instead of an IdFactory id. They take
no recorded input (the input log's `ships` are the scene's `ships` only;
sim_wasm likewise skips NPCs). `overShipCap: true` lets a scene go past the
room's ship cap (110 NPCs / 128 ships, engine_limits.ts 'novajs'), which
`insertNpc` refuses, by doing insertNpc's own steps without `shipSlotFree`;
only the 200-ship bench and soak scenes set it (the puppet bench200 never
meets the cap). Nothing in the slice reads the cap after genesis.

Scenes (each PARITY / DIGEST / ROLLBACK OK native and wasm; reduced TS
world = FULL world on every traced field, every tick):
- `ai_dogfight.json`: three Concord of Meridian (gövt 128) against three
  Verge Raiders (129); targets chosen, two kills, retargets, two disables.
- `ai_retarget.json`: a Concord corsair kills four Raider motes one by one,
  retargeting to the nearest each time; own-govt defenders take up its
  attacks; a far Amber Compact corsair (130, the Concord's ally) is drawn in;
  an input-driven puppet skiff in the middle; the patrol brake
  (`turnBack`).
- `ai_seam.json`: the fight astride the torus corner (±10000), so scans,
  steering at a target uuid, bearings, waypoints and every shot cross the
  wrap.

With the debug asserts on (they catch, say, an aggressor read while the hit
batch's provokes are pending, which seldom shows in a trace), build with
`CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` into a `CARGO_TARGET_DIR` of its
own and run any soak from there; `--ai2 --escorts --bays --real-weapons
--encounters --subs --pd --beams` reaches every such reader.

Soak: `node ts_harness/ai_soak.mjs <firstSeed> <count> <npcs> <ticks>
[outDir] [--rollback]` builds random ai scenes from seeds (hull and gövt mix,
a quarter of them at the torus corner, 0-2 puppets) and checks TS vs native
vs wasm on the trace (every tick) and the digest, plus native rollback.

New traced fields: `NpcComponent.*`, `GovtComponent.id`,
`WeaponsStateComponent[*].target`, `str:MovementState.turnTo` (the uuid form;
`str:` = the value if it is a string, else null), projectile
`FiringGroup.govt`. Digest encoders: GovtComponent, NpcComponent, the
`TurnTo::Target` form, FiringGroup.govt, WeaponState.target.

**Unsupported, refused at load or panicking where it would act:** AI types
other than 3 (traders, interceptors, ...; their genesis NpcState carries
`destination`, refused by name); any NpcState key other than aiType, mode,
waypoint, nextDecision, departAt, aggressor, aggressorSince; modes other
than attack/patrol at genesis; inertialess hulls; hull AI flags (standoff,
swarms, runs when out of ammo, afterburner, asteroid work, shuttling);
cloaking devices; beams and bays on an NPC (combat2 ports cloaks and
beams); gövt flags warships retreat at
25%, prefers hypergates, starts disabled; the components of formations,
escorts, assistance, holds, mission ships, player escorts, legal records,
contraband, boarding, bay fighters, the aggression record
(`npc::UNSUPPORTED_GENESIS_AI`). At run time: an NPC whose `departAt` comes
due (the departure jump; the roll is 120-300 s, so scenes stay under 3600
ticks; ported in the travel stage) and a plunder boarding (only reachable with AI 1/2 hulks) panic.

### Travel stage (`travel`)

`slices.json` `travel` = ai + PlanetTargetProvider, PlanetAnimationProvider,
PlanetDataProvider, NpcRespawnSystem, JumpSequenceSystem,
EffectiveMovementPhysics, JumpDisableCancelSystem, GravitySystem: NPCs leave
by jumping out, the npc spawner keeps the system's traffic topped up (jump-in
arrivals under the arrival brake, and hypergate arrivals), and planets pull
ships in. The order is `sim::SYSTEM_ORDER_TRAVEL` (copied from the bundle).
Code: `systems/travel.rs` (world entities, jumps, movement physics, gravity),
`systems/spawn.rs` (the spawner); hooks in `npc.rs` marked
`// travel-track hook` (decision bails while departing or jumping, the
`depart` steering mode, jumping ships cease fire).

**Planets and the singleton are live entities.** The bundle's `statics` are
no longer `Data::static_entities`: in every stage, `load_world_entities`
inserts them as `Kind::World` entities with a `WorldEntityState` group (Planet,
PlanetData, MultiplayerData, SingletonComponent, the planet
AnimationComponent, the NpcSpawner), then reorders the World by the bundle's
`order` (TS insertion order: the digest and gravity iterate it). The trace
skips them (no trace schema for them); the digest hashes them as before.
`travel::world_entity_name` gives their digest names.

| TS | Rust | what of it |
|---|---|---|
| Planet{Target,Animation,Data}Provider (planet_plugin.ts) | ported | the providers' values; nothing in the slice targets a planet (player control) |
| JumpSequenceSystem (jump_plugin.ts) | ported, NPC vanish path | overrideControls; stopping (inertial brake max(speed/3.2, 30), turnBack; inertialess sheds accel·dt to 60), aligning (`turnTo`, aligned at < 1e-9), spinup (round(1000/r²) ms), accelerating (depart at round(3000/r) − spinup), then the ship is deleted with a DeleteEvent |
| npc_decision.ts departure | ported (the ai stage still panics) | `departAt` due: mode `depart` with a JumpSequence to a random heading; `departHeading` for gate leavers |
| EffectiveMovementPhysics | ported | speed ceiling, the arrival brake (`ArrivalBrake`, 800 ms from 1450), the decayed speed cap (accel·0.8), uncharged turn rate, the jump burn (maxV 1500) |
| JumpDisableCancelSystem | ported | a disabled ship's jump ends |
| GravitySystem (gravity.ts) | ported | NEAR 30, FAR 8.6e6, wells in insertion order |
| NpcRespawnSystem / respawnTraffic (npc_spawner.ts) | ported: düde entries | live count vs targetCount, the 4–10 s delay, `pickWeighted`, `maybeSpawnPers` (one draw, no përs), `jumpInState` (bearing, distance 1800–2300, speed 1450), id minted before the ship-cap check (110 NPCs / 128 ships), `markDudeBooty`, the arrival brake; hypergate arrivals: `gateArrivalState` (working gates sorted by uuid, the 'may' roll, the emergence angle), staging on the spawner (`gateArrivals`, emergeAt), emergence at the gate centre at 2× top speed, leaving at once |

Spawned ships are built the way `spawnNpc` builds them: at load the engine makes one
template per shïp, gövt and AI type that the room's tables name (`spawn::template`:
`makeNpcShip`, derived), and the Provide systems do the rest in the ship's first step
(`derive::provide_at`, `providers.rs`). The caps: `rules.limits`.

Scenes (each PARITY / DIGEST / ROLLBACK OK native and wasm; reduced TS world =
FULL world on every traced field, every tick):
- `travel_depart.json`: departures at once (every jump stage, through the
  vanish), after flying out past the no-jump radius, and later from a fight.
- `travel_jump_cancel.json`: a departing ship is disabled mid-jump
  (JumpDisableCancel).
- `travel_gravity.json`: gravity wells on two planets, ships falling past.
- `travel_respawn.json`: 3600 ticks of departures, kills and respawns (7
  jump-in arrivals under the arrival brake; a stock-style düde with booty and
  an inline düde).
- `travel_gate.json`: Kestrel (nova:129) with a working hypergate; gate
  arrivals staged and emerging, mixed with jump-ins.

Soak: `ai_soak.mjs ... --arrivals` runs the travel stage (about half the
NPCs get a `departAt`, gravity on 0–2 planets, a spawner topping up to the
scene's NPC count, about 40% of seeds in the hypergate system).

Digest encoders: ArrivalBrake, Booty, JumpSequence, PlanetTargetComponent,
NpcSpawner (incl. gateArrivals), the planet AnimationComponent,
NpcComponent.departHeading.

**Unsupported, refused at load or panicking where it would act:**
player-driven travel (PlayerJumpControl, JumpRoute*, Autopilot,
AttemptLanding, HyperspaceArrival, GateArrival/GateDeparture transitions,
FoldState, a planet target on a ship, non-vanishing jumps); NPC landing
(AI 1/2, not in the ai slice); DefenseFleet and reinforcements (neither is in
the reduced order; the full-world check shows they never act in these
scenes); asteroids; spawner fleets (flët entries), përs, spawn bits,
appearOn, immune-to-player (all of these: see "Encounters stage"), and before the ai2 stage
starts-disabled and prefers-hypergates gövts (`spawn::gate_use`); ionized ships; more than 8 staged gate arrivals
(panics). The ai stage's genesis refusals still hold
(`travel::load_genesis_travel` checks `UNSUPPORTED_GENESIS_AI`).

### Combat remainder (`combat2` stage)

`slices.json` `combat2` = travel + the combat remainder's systems: the AI
melee with rockets and quadrant guns, submunitions and detonate-on-expiry,
ionization, shield flashes, damaging ship explosions, cloaks, point defense
against missiles, and beams. Branch `experiment/rust-core-combat2`. The
order is `sim::SYSTEM_ORDER_COMBAT2`; the step is `combat2::step_combat2`,
`travel::step_travel` with the combat remainder's calls at the TS
positions. The travel track's code runs for combat2 through
`Stage::has_travel()` (genesis travel components, NPC departures); its
EffectiveMovementPhysics multiplies in `ionization::ion_factors` (TS
`ionSlowdown`; (1, 1) in the travel stage, which refuses a charge). Code: `systems/beams.rs`, `cloak.rs`,
`ionization.rs`, `point_defense.rs`, `combat2.rs` (genesis parsing,
refusals, rules), plus combat2 branches in `weapons.rs`, `projectiles.rs`,
`combat.rs`, `npc.rs`. Earlier stages are unchanged (their scenes and
orders are as before; combat2-only features are refused there).

| TS | Rust | what of it |
|---|---|---|
| rockets (wëap guidance 6), front/rear quadrant guns (7/8) | `weapons.rs`, `projectiles.rs` (all stages) | rocket thrust toward Speed, zero-order/first-order fallback aim inside the quadrant, straight out of the nose/tail outside it |
| fire_weapon_plugin.ts `fireSubs`, submunition_rule.ts, engine_limits.ts family budget, ProjectileExpire/Explode-on-expiry | `weapons::fire_subs`, `combat.rs` | sub counts, limits, theta spread (PRNG order as TS), family budget split, subIfExpire, detonate when shot expires |
| ShipIonizationProvider, ShipIonizationColorProvider, IonizedSystem, IonizationRecharge, EffectiveMovementPhysics's `ionSlowdown`, DamageSystem's ion branch, ShieldFlash + ShieldFlashEndSystem | `ionization.rs`, `combat.rs` | `ionizedNow`, ion slowdown, uncapped recharge, cantFireWhileIonized |
| ProjectileDeathSystem, ship explosions with damage (≥ 100 t), makeShipExplosionHull | `combat.rs`, `HullShape::Square` | the explosion's square hurtbox, a missile killed by damage dies |
| CloakProvider, CloakScannerProvider, CloakDrainSystem, CloakDecloakOnHitSystem, DropCloakedTarget, isCloaked/isTargetable readers | `cloak.rs` | drain (not-held branch), decloak on hit, fireWhileCloaked, missile lock suspension, NPC hostile scan skips cloaked ships |
| point_defense.ts, flock.ts PD rule, choosePointDefenseTarget, ShipPointDefenseVulnerability, projectileMayStrike's PD rule | `point_defense.rs`, `weapons.rs`, `combat.rs` | PD turrets fire on their own at the best missile in reach; a PD round hurts only such missiles |
| beam_plugin.ts BeamWeaponEntry (fire, fireFromEntity, refusalReloads), BeamResetSystem, BeamSystem, BeamCollisionSystem (`beamHullHitFraction`), BeamDamageSystem; KnockbackSystem's beam cap; makeBeamHull | `beams.rs`, `HullShape::Beam` | beams hang off the firer (anchorBeam/aimBeam), turret beams swing onto the target and end with it, NPC turret beams run the 30/s Count clock, rays cast against the hit hull, the Count shared over the damage window, PD beams, beam caps |
| NPC fire control on subReach / beam mounts | `npc.rs` | reach = max(reach, subReach); beam mounts accepted in combat2 |

Scenes may carry `patches` (deep-merged
into the synthetic records before the world is built, `sceneGameData`), and
an NPC entry may say `cloaked: true` (`applyCombat2Npc`).

Scenes (each PARITY / DIGEST / ROLLBACK OK native and wasm; reduced TS
world = FULL world on every traced field, every tick): `rockets_quadrant`,
`submunitions`, `ionization`, `ship_explosion`, `cloak`, `point_defense`,
`beams` (see each file's `_doc`).

Soak options (`ts_harness/ai_soak.mjs`, default off; any of them runs the
combat2 slice): `--rockets --subs --ionization --explosions --pd --cloak
--beams`, each merging its scene's patches (`--cloak` also turns a quarter of
the NPCs into Shrike Ghosts, a fifth of the cloak-capable ones starting
cloaked). With `--arrivals` the combat2 scene keeps the travel departures,
gravity and gate system but not the spawner (refused in combat2).

New traced fields: ship `Ionization.*`, `IonizationColorComponent.color`,
`IsIonizedComponent`, `ShieldFlash.level/since`,
`CloakActiveComponent.active/since`; projectile `ShotFamilyBudget`; a `beam`
kind (MovementState, fire time, target, BeamData.id, Source, Owner,
FiringGroup, BeamState.*). Digest encoders: Ionization,
IonizationColorComponent, IsIonizedComponent, ShieldFlash,
CloakActiveComponent, VulnerableToPD, ShotFamilyBudget, BeamData,
BeamState; a beam's entity name.

The cloak systems read the ship track's capabilities (`ShipStatus::cloak`,
`cloak_scanner`; the earlier `cloak_cap` / `cloak_scanner_targets_cloaked`
stopgaps are gone) and EffectiveMovementPhysics the live ShipPhysics
(`travel::ship_phys`).

**Unsupported, refused at load or panicking where it would act:** fighter
bays (BayWeaponData and everything of bay_plugin.ts); asteroids (no
asteroid entities: travel/spawn); submunitions that fire at the nearest
target (`nearestValidSubTarget`); tractor beams (negative Impact); point
defense against ships (a PD-vulnerable ship as prey, a PD round or beam
striking a ship: hostility.ts `isPointDefenseEnemy`); CloakControlSystem
(players) and NPC cloaking decisions (npc_cloak.ts; hulls with AI cloak
flags); a held cloak (formation escorts); the afterburner and strict-play
branches of EffectiveMovementPhysics; the npc spawner (NpcRespawnSystem:
spawned ships would need the combat remainder's components; spawn.rs
refuses it outside the travel stage); energy/fuel
ammo; the genesis
components in `combat2::UNSUPPORTED_GENESIS_COMBAT2`.

### Ship stage (`ship` stage)

`slices.json` `ship` = combat2 + ship and outfit state: outfits drive the ship's
derived stats exactly as TS does. Code: `systems/ship.rs`; state in
`ShipParts` (`ship_physics`, `fuel`, `cargo`) and the ship-track block of
`ShipStatus` (`repair`, `cloak`, `cloak_scanner`, `iff`); outfit tables
`Data::outfit_ship` / `ship_state` / `cargo_keys` (`ship::load`). The order
(`sim::SYSTEM_ORDER_SHIP`, step `ship::step`) is the combat2 order with the
ship systems at their TS places (CloakProvider / CloakScannerProvider are
this track's real providers here; combat2's only assert). In the ship stage
the npc spawner works (combat2 refuses it): ShipIonizationProvider /
ShipIonizationColorProvider are ported for real (`ship::ship_ionization_providers`,
reconciling the uncapped ion charge from the live ShipPhysics), so spawned
ships get their combat-remainder state from the providers; CloakDrainSystem
drains Fuel (`cloak.rs`, a `// ship-track hook`). The travel systems read the ship's live
ShipPhysics (`travel::ship_phys`, from `ShipParts::ship_physics`) in every
stage, so the travel stage's one-ShipPhysics-per-shïp refusal is gone and a
jump, gravity or the arrival brake sees the outfit-derived (and, after an
ammo spend, re-derived) values; spawned ships take their ship state from the
spawn template's derived entity (ShipPhysics, capabilities: `ship::parse_genesis`,
`insert_status`), Fuel and Cargo from the providers.

| TS | Rust | what of it |
|---|---|---|
| `deriveShipPhysics` = `applyOutfitPhysics` (outfit_plugin.ts) + `installedOutfitMass` | ported (`derive_ship_physics`) | hull physics + each owned oütf (count > 0, Map order): numbers `+= v·count`, freeMass `-= installedOutfitMass·count` (hull-mass scaling), booleans OR'd; keys the hull lacks skipped |
| ShipPhysicsProvider | ported (provide if missing) | genesis ships hold it: checked bit for bit against the derivation at load |
| `refreshAfterSpend` → `outfitsEdited({rounds})` → `refreshShipPhysics` / `sameShipPhysics` | ported (hooks in `weapons.rs`) | a spent round whose oütf changes physics re-derives ShipPhysics, replaced only when a key differs (`===`); **every stage** (the AI slice's constant speed/accel/turn shortcut is gone: NpcSteering reads the live ShipPhysics) |
| ShipShieldProvider, ShipArmorProvider, ShipFuelProvider (`reconcileStat`, `shipFuelBounds`) | ported (`providers::ship_stat_provider` every combat stage, `ship_fuel_provider`) | bounds from ShipPhysics each step, `current` clamped only when a bound changes; no hull fuel regen to take off (no pilots) |
| FuelRecharge | ported | as Shield/Armor: suspended while disabled or exploding |
| `hasAmmo` / `consumeAmmo`, energy branch | ported (`has_energy`, `consume_energy`) | `fuel.current >= cost`; `max(min, current - cost)` |
| ShipMovementPhysicsProvider | ported (provide if missing) | `getShipMovementPhysics` (uncharged turn rate); no `update`, so before the ship stage a re-derived ShipPhysics leaves MovementPhysics alone, as in TS |
| EffectiveMovementPhysics (afterburner_plugin.ts) | the travel track's port (`travel::effective_movement_physics`, with combat2's `ion_factors`), no afterburner/strict | MovementPhysics rewritten from the live ShipPhysics every step; `decayedSpeedCap` decays an over-speed ship's cap; arrival brake and jump stage as in the travel stage |
| ShipMovementStateProvider | ported | three draws for a ship without MovementState (none in the scenes: genesis and spawned ships have it) |
| ShipCargoProvider | ported | empty hold (`Cargo::EMPTY`) |
| RepairProvider, CloakProvider, CloakScannerProvider, IffProvider | ported (`capability_provider`) | `deriveRepair` / `deriveIff` (first owned oütf with the flag), `deriveCloak` / `deriveCloakScanner` (OR'd flags, `minNonzero` drains, `|` rawModVal); checked against the genesis components at load |
| ShipDisableSystem's repair (`rollRepairTime`, `repairedArmor`) | ported (two `// ship-track hook` lines in `combat.rs`) | one draw on disabling with a repair system; self-repair to `(fraction + 0.01)·max` when due |
| ShipDataProvider, ActiveSecondaryProvider | no-ops | ShipData is `Data` tables; ActiveSecondary needs ControlledBy (refused) |
| ShipOutfitsProvider, OutfitWeaponProvider, JammingProvider | assert only | genesis ships hold their outputs; their `update` (OutfitsState reassigned) is refused |

The capabilities have snapshot policy 'skip' in TS (re-derived at restore);
Rust snapshots them, which is the same because nothing reassigns OutfitsState
(refused below), so they never change mid-run. ShipPhysics likewise always
equals the derivation from the current outfits. Neither is hashed (not
serializer-registered); Fuel (stat) and Cargo (`[key, tons][]`) are.

Scenes (each PARITY / DIGEST / ROLLBACK OK native and wasm; reduced TS world
= FULL world on every traced field, every tick):
- `ship_fuel.json`: puppets with Spark Casters (wëap 160, 5 fuel a shot),
  Fuel Scoops, a Fuel Tank; one starts at 60 fuel.
- `ship_ammo_physics.json`: NPCs firing Anchor Torpedoes (oütf 177: freeMass
  3, accel -1.08, turn -0.005 a round): ShipPhysics re-derived on each spend,
  MovementPhysics and steering follow; Vector Thrusters, Hull Plating, the
  stock Harrier.
- `ship_energy.json`: NPC fights with Spark Casters; one starts nearly dry.
- `ship_repair.json`: a puppet disabled on the genesis tick with Patch
  Drones repairs itself mid-run; one without stays disabled; Patch-Drone
  skiffs disabled in a fight draw repair times.
- `ship_cargo.json`: genesis holds, a provided empty hold, Cargo Pods, the
  four capabilities (two cloaks merged on a puppet, Survey Suite).
- `ship_handling.json`: thrusters and plating; a ship launched far over its
  top speed decays its cap.
- `ship_travel.json`: travel in the ship stage: outfit-heavy NPCs depart by
  jump after spending physics-changing ammo or with thrusters on, a gravity
  well, the spawner topping traffic up with stock-outfitted düde ships.
- `ship_cloak.json`: the combat remainder in the ship stage: the cloak
  melee with the ionization patches, cloaks that drain fuel (two drop when
  the tank runs dry), ship-track outfits.

Before the ship stage, the combat and ai scenes still equal the full world on
every traced field except `Fuel.*` (`compare_full.mjs --ignore Fuel.`): the
full world's ShipFuelProvider gives every ship a FuelComponent, which those
slices do not have.

Scene ship specs take `outfits` ([[oütf, count], ...], replacing the stock
loadout, in Map order), `cargo` ([[key, tons], ...]), and starting `fuel`,
`shield`, `armor` (the providers set the bounds on the genesis tick;
`scene_world.mjs applyShipState`). A ship disabled on the genesis tick is
accepted in this stage (DisabledComponent with `repairAt`; no hulks).

Soak: `ai_soak.mjs ... --outfits` runs the ship stage (with `--arrivals`
also departures, the spawner and gravity; with combat2 options their
patches, but no spawner) with a random loadout on every
genesis ship (weapons with ammo or energy, handling/armour/fuel/repair/
sensor outfits, sometimes low fuel; puppets also cloaks and a hold).
`ai_soak.mjs ... --dense` packs the NPCs like the bench's `dense<N>` scenes
(big hulls 150-210 px apart, many mounts, point defense against a lot of
missiles; a third of the seeds without the shield stack, so ships die in the
crowd); it takes `--rollback`, `--arrivals` (departures, gravity and gate
system, no spawner), the stage options and the combat options (`--pd --subs
--beams --rockets --ionization --explosions --cloak`), `--outfits` and
`--refusals`. Loadouts stay within 8 wëaps and 12 oütfs. With the
combat or escort options each seed prints coverage counts (PD shots by
target, submunitions, beams, captures).

**Engine-limit refusals (#479).** A scene with `limits: "original"` runs under
that room rule: `buildSceneWorld` applies it before any ship is in
(`applyRoomRules`), and the 'room rules' entity loads as a world entity
(`WorldEntityState::room_rules`, digest encoder RoomRules). A `roomRules` record of the server may change
`limits` and `pointDefense` in a run (`rules_limits`, `rules_fleet`, `rules_pd`): `sim::rules` looks them up as each step
begins. A directly fired
shot refused by a full table (128 shots, 64 beams) then costs its wëap's
reload. As in TS, `fire_from_entity` returns the refusal (TS `null`) apart from
nothing to fire at (`undefined`), and WeaponsSystem keeps it in a local for
that ship, so a simultaneous volley that makes no fire call (no ammo) is never
charged. `cap_refused.json` runs both cases for projectiles and beams, on both
sides of the rollback point, with the synthetic volley weapons (wëap 162 Hail
Rack, 163 Fan Lance; oütf 178-180). `ts_harness/refusal_coverage.mjs <bundle>
<trace>` counts refusal reloads and dry volleys from the trace; `parity.sh`
prints its line for scenes under refusal-reload limits. Soak: `ai_soak.mjs ...
--outfits --refusals` (original limits, the volley weapons on about half the
ships).

New traced fields: `Fuel.*`, `ShipPhysicsComponent.{speed, acceleration,
turnRate, freeMass, shield, armor, energy, energyRecharge}`,
`RepairComponent.hasRepairSystem`, `IffComponent.hasIff`,
`CloakComponent.canCloak`, `CloakScannerComponent.hasScanner` (every stage:
the genesis ships carry them). Digest encoders: Cargo, Fuel.

**Unsupported, refused at load:** oütf physics whose value type does not match the hull's key
(boolean on a number or the reverse); a ShipPhysics with keys other than
the 25 known; a genesis ShipPhysicsComponent or capability that is not the
derivation from the ship's outfits; a hulk; and
genesis ships with the components in `ship::UNSUPPORTED_GENESIS_SHIP`
(combat2's list but DisabledComponent and Fuel, plus ShipControlState,
StrictPlay, ActiveSecondaryWeapon, AppliedOutfitsComponent). Cloaking and
ionization behaviour are the combat track's.

### Encounters stage (`encounters` stage)

`slices.json` `encounters` = ship + the world objects and encounters of wave 3
track C. Code: `systems/asteroids.rs`
(rocks, debris, scoop), `systems/encounters.rs` (reinforcements, defence
fleets, holds, the loader and the step), `systems/spawn.rs` (the spawner's
fleets, përs and spawn bits). State: rocks, debris, the field, the
reinforcement call and the defence record are `Kind::World` entities
(`WorldEntityState`); a ship's përs identity, immunity and stellar defence are
in `TravelState`, its SystemHold in `NpcExtra` (`ai2::HoldReason`). Order: `sim::SYSTEM_ORDER_ENCOUNTERS`, step
`encounters::step`.

| TS | Rust | what of it |
|---|---|---|
| AsteroidMotionSystem, AsteroidRespawnSystem, AsteroidDamageSystem | ported (`asteroids.rs`) | drift and tumble, the field topped back up, damage by strength, breakup into fragments and mineral boxes; mining beams, `passOverAsteroids` locks and rock-hitting proximity fuses |
| DebrisMotionSystem, ScoopSystem | ported for NPCs and puppets | box drift and expiry; a scoop's collision fills the ship's own hold |
| JunkUpkeepSystem, BombSystem | no-ops in this stage | both act for ControlledBy ships only; `bombs_junk` checks that nothing happens to other ships. A pilot's jünk is kept up in the player stages; bombs are refused at load |
| ExplosionAnimationProvider | no-op | ExplosionData is on display-side entities only |
| ReinforcementCallSystem, ReinforcementAttackCallSystem, ReinforcementArrivalSystem | ported, NPC callers | `considerCall` (odds, side, distance), the delay, cancelling when the caller or victim goes, the once-per-interval limit, arrival by jump |
| DefenseFleetSystem | ported: the stand-down | dead and vanished defenders leave the record; with no demander the rest are released, fly home and leave the world as they land. Launching needs a player's demand |
| SystemHold (`shipOffer`, `reinforcement`, `defense`) | ported | a held ship does not depart |
| NpcRespawnSystem / `respawnTraffic` | the rest ported | flët entries (the lead; its escorts in the escorts stage), përs, `appearOn` / spawn bits, `immuneToPlayer`, gated arrivals |

The spawner's spawn bits never change without a player entrant, so the harness
works out the effective tables from the engine's own code and Rust needs no NCB
evaluator. `npc::engage` pushes the attack call's `NpcAttackStart` itself, by TS's
`starts` test, in a system that has a reinforcement flët (elsewhere the event
has no handler that could act).

Scenes (each PARITY / DIGEST / ROLLBACK OK native and wasm; reduced = FULL):
`asteroid_field` (damage, breakup, respawn), `asteroid_mining` (debris, scoop,
mining beams, blasts, fuses), `reinforcements`, `reinforcements_cancel`,
`spawner_fleets`, `spawner_pers`, `defense_stand_down`, `bombs_junk`.
Scene options are listed at the top of `ts_harness/encounters_scene.mjs`.
Soak: `ai_soak.mjs ... --asteroids --encounters`, with any other option.

**Unsupported, refused at load:** before the
escorts stage a spawner flët that can have escorts and a fleet lead with bays; përs, düdes and fleets of an AI
type other than 3, and starts-disabled and prefers-hypergates gövts (in `ai2`
any type and any gövt loads); a FiringGroup that is not the ship's own; a defence
record with demanders; ControlledBy, and with it every player branch (the player's hold,
inhibitors, calls the player causes, bombs, junk upkeep).

**Loads, then panics where it would act:** before the escorts stage a
reinforcement flët that arrives with escorts (a system can name one that is
never called); more than
8 staged gate arrivals.

### Ai2 stage (`ai2` stage)

`slices.json` `ai2` = encounters + the rest of the NPC AI (18
systems, 109 in all; `sim::SYSTEM_ORDER_AI2`): AI types 1, 2 and 4, landing,
gates, retreat, hull AI flags, inertialess hulls, NPC cloaks, plunder and
capture, contraband scan passes, assistance, attribution and kill credit, armed
stellars, the legacy marker AI, miner hulls, a stellar's defenders.

**Where the code is.** `NpcDecisionSystem`, `NpcSteeringSystem`,
`NpcFireControlSystem` and `NpcAggressionSystem` stay one function each in
`systems/npc.rs`, for every stage; their new branches are behind
`data.stage.has_ai2()` and call `systems/ai2/`:

| file | TS |
|---|---|
| `mod.rs` | the stage's types, genesis loading, refusals, `npc_passes` |
| `decide.rs` | npc_decision.ts: traders, interceptors, plunder choice, gates, holds, out of ammo; `defenderDecision` (every stage with encounters) |
| `mine.rs` | npc_mining.ts and `fireAtRock`: what a miner hull works on next, firing at the rock (its steering is in `steer.rs`) |
| `retreat.rs` | npc_retreat.ts (gövt Flags 0x0010) |
| `steer.rs` | npc_steering.ts, inertialess_steering.ts, npc_departure.ts, NpcAfterburnerSystem |
| `cloak.rs` | npc_cloak.ts, without a formation |
| `plunder.rs` | NpcPlunderBoardSystem, `captureHulk`, NpcHulkCapturedSystem |
| `scan.rs` | AI 4's scan target, ContrabandScanSystem (NPC part) |
| `credit.rs` | DamageAttribution, KillCredit, DisableCredit, AttributionReset |
| `assist.rs`, `hail.rs` | AssistBehaviorSystem; `assistWillingness`, **known wrong (#478), ported as is**: main will change it, so it has its own file |
| `legacy.rs` | ChooseRandomTarget, FollowAndShootAI, ShootAllWeaponsAI |
| `stellar.rs` | StellarFireControlSystem, the weapons of a stellar |

**State.** `NpcExtra` (an `opt_group`, `groups.rs`) holds the NpcState keys and
AI components few ships have; an empty one is never allocated.
`ShipStatus.attribution` holds DamageAttribution. `Data.ai2` holds what is
constant for a run (the system's gövt, cloaks, burners, armed stellars).

**One pass or several.** The ship stage fuses decision, steering and fire
control into one loop over the ships. That is exact only while no ship's
later system reads what another ship's earlier one writes. `Data.ai2.split`
is set at load when the scene's data can break it (cloaking hulls, gate users
with a working gate, plunderers, scanning interceptors); `npc_passes` then runs the systems one after the other.

**Armed stellars.** The weapons of an armed stellar live in its entity's
`ShipParts`, and WeaponsSystem visits stellars before ships. The load checks
that this is the entity order and refuses the scene otherwise. Their shots
(`stellar::fired_by_stellar`, from the owner) hit only the ship
they were aimed at.

**Systems that can do nothing here**, since every pilot's component is
refused: AggressionDamageSystem and AggressionSweepSystem (ControlledBy
ships), StellarAutoClearanceSystem (a pilot's landing request),
NpcWingCommand (EscortCommand: the escorts stage). TargetIndexProvider provides an
unregistered UI index and is not held. For the same reason the
advanced-rating afterburner never lights and `plunderArmorFloor` never
applies.

Scenes, each 6 × OK in `parity.sh`, reduced = full world on every traced
field: `ai2_traders`, `ai2_nowhere`, `ai2_gates`, `ai2_interceptor`,
`ai2_holds`, `ai2_retreat`, `ai2_hulls`, `ai2_inertialess`, `ai2_cloak`,
`ai2_plunder`, `ai2_boarding`, `ai2_derelict`, `ai2_credit`, `ai2_legacy`,
`ai2_spawner`, `ai2_stellar`, `ai2_stellar_guns`, `ai2_miners`,
`ai2_defenders`, `ai2_attack_calls`, `ai2_spawn_cloak`; each `_doc` says what it
covers. NPC specs take `npcState`, `target`, `hold`, `assisting`, `boarded`,
`attribution`, `chooseRandomTarget`, `follow` and `shootAll`
(`scene_world.mjs` `applyAi2Scene`).

Soak: `ai_soak.mjs ... --ai2` turns the scene the other options make into one
of this stage (random AI types, gövt and hull flags, cloaks, holds, armed
stellars; with `--asteroids` miner hulls, with `--encounters` defenders). `node bench/real_probe.mjs <nova_sim>` lists what
the stage still refuses of the local game data.

**Not testable here:** launching defenders. DefenseFleetSystem launches for
`demanders`, and drops every demander that is not a pilot's ship (ControlledBy)
each tick, so without a pilot nothing ever launches. `ai2_defenders` starts with
the defenders out.

**Unsupported, refused at load** (besides the encounters stage's): the components in
`ai2::UNSUPPORTED_GENESIS_AI2` (pilots', escorts', missions',
fighters'); Boarded keys of a pilot's plunder; an unknown SystemHold reason;
an armed stellar after a ship in entity
order; spawner templates with NpcState keys or components a fresh spawn does
not have.

**Spawned gövts that prefer hypergates or start disabled** (`spawn.rs`, from this
stage on). `SpawnEntry::gate_use` is npc_hypergate.ts `gateUse`: of a gövt with
Flags2 0x0040 every arrival comes out of a working gate, with no draw for
whether; one with neither flag draws for it; 0x0020 (never) wins over both.
A përs always jumps in. A gövt with Flags 0x0800 spawns hulks:
`SpawnTemplate::hulk`, whose Shield, Armor and DisabledComponent are the
template's (`makeHulk`), and whose `hulk` mark goes in `NpcExtra`; one that is
here already lies at rest and up to 2000 px out. All that spawns takes this way: the
spawner's düdes, flëts and përs, a room filled for its entrant, reinforcement
flëts and defence fleets. A mission's ships come from the owner's client, hulks by
gövt or by goal (`missions_scene.mjs` `disableMissionShip`; `hulk: true` on a ship
spec is a rescue's). Scenes: `spawn_gates`, `spawn_derelicts`, `pilot_derelicts`,
and `spawn_flak` (a new ship's guns start over, whatever its template's did).
`ts_harness/spawn_coverage.mjs <bundle> <ts_trace>` counts how such ships came and
what became of them; the soak's `--ai2` makes both kinds. Spawners had neither before, so an
`--ai2` seed noted down before then makes another scene now: a failure recorded with
one has to be run from its own commit.

The soak's `--barrels` gives every hull two to four barrels a class and every ship
that is spawned or launched fixed guns, turrets and point defense, some quick enough to fire
in a ship's first tick. Without it no soak or scene had a gun like that: the templates'
own first tick then left their cursors as new, and a bug in handing them on
could not show (`spawn_flak`). Some of the point defense fires from the exit point nearest the target
(`pd_closest`: with its trigger up it is given no target of its own). `spawn::untouched_guns` now also refuses a template whose
guns the first tick left changed in any other way.
`ts_harness/barrel_coverage.mjs` counts them.

The soak's `--visitors` (with `--player`) has pilots fly in during the run with every kind of weapon,
who fire them all; `ts_harness/arrival_coverage.mjs <bundle> <ts_trace>` counts what
pilots that arrived fired, launched and set off.

### Escorts stage (`escorts` stage)

The union stage: `slices.json` `escorts` = ai2 + the escort systems, fighter
bays and point defense against fighters, the NPC half (21 systems, 130 in
all; `sim::SYSTEM_ORDER_ESCORTS`). The `player` stage goes on top of it, and
`missions`, the last in the file, on top of that.
Code: `systems/escorts.rs` (step, load, refusals, commands, the hooks npc.rs
and `ai2/` call), `formation.rs`, `bays.rs`, `hostility.rs`, and the fighter
half of `point_defense.rs`. State: `EscortState` (`formation`, `command`,
`bay_fighter`, `returning`), a table of its own (`groups.rs`) with a row for
the ships that have some of it, read and written only through
`escorts::escort_of` and `escort_mut`; a fighter's Owner and Source and a
ship's FiringGroup use the fields projectiles already had. Static data:
`Data::escorts` (`bays::EscortData`).

**Cost where unused.** `Data::escorts.any` is fixed at load: some genesis ship
has a Formation or EscortCommand, some ship the scene can hold (genesis, spawn
template, or a fighter's own bay) mounts a bay, or some spawner's or
reinforcement flët can bring escorts. Without it every hook of this stage
returns at once and the step IS the ai2 stage's, fused blocks and all.

| TS | Rust | notes |
|---|---|---|
| FormationSystem, `steerFormation`, FormationCarrySystem, `nextFormationSlot` | ported (`formation.rs`) | stations, the RCS trim, the carry; the player's gate and landing branches need refused components |
| EscortCommandPropagation, EscortCommandBehavior | ported (`escorts.rs`) | every order; orders are read as the system starts, so one sinks a level per step |
| NpcWingCommand, OutOfAmmoFighter | ported | an NPC carrier's fighters attack its target, form up, or come home |
| ReturnHomeSuperseded | ported, **never reached by a scene** | both NPC order systems skip a returning fighter; only a player's order supersedes a return |
| `BayWeaponEntry.fire`, `noteFighterAmmo` | ported (`bays::fire`, from `weapons::fire_from_entity`) | uuid `bay:sim`, minted after the slot check as in TS |
| BayLaunchBrakeSystem, ReturnToBase (`steerHome`), ReturnVulnerability, BayDockRange, CollectableEscortAI, `refundFighterToBay` | ported (`bays.rs`) | |
| OrphanedBayFighterAI | ported | the fighter turns NPC in mode 'depart' and leaves by the travel stage's jump |
| npc_decision `fleetLeaderLeaving`, the live-fleet and patrol clauses; npc_targeting `provokeLeaderFleet`; the steering and fire-control early outs | hooks in `npc.rs`, each marked `// escorts-track hook` | |
| hostility.ts `isPointDefenseEnemy`, on_sight.ts, `flockParent` | ported (`hostility.rs`) | the player's clauses are false: their components are refused |
| MarkPlayerEscorts, EscortPayroll, EscortIdentity, FighterJumpRecall, EscortFollowJumpBegin, EscortReattach, EscortLanding, OrphanedPlayerFighter, FleetCargoEscortDeath | not called | every row needs a component refused at load; see the player escorts stage |

**Fighters.** The engine makes the fighter of every bay in the game data itself
(`bays::fighter`): its shïp with the stock it is sold with, in the record's own order
(bundle `outfitOrder`, since JSON readers may sort the keys), derived, and TS's launch figures. A launch copies it
with this launch's kinematics, owner, slot and gövt; the
Provide systems complete it in the next step, as every ship. So a bay may come aboard in flight. What TS's own `fire`
made (`scene_world.mjs fighterTemplatesOf`) is in the file beside the bundle and only
compared with it (`derive_check.rs`).

**Spawned fleets.** `spawn::spawn_fleet` is `spawnFleet`: every escort count is
drawn first, then the escorts are placed (`formation::FleetLayout`), inserted
(uuid minted before the ship cap check; a refused one leaves its slot empty)
and joined to the lead (`formation::join_fleet`: Formation and FiringGroup). It
returns the indices, lead first: a jump-in brakes them all, a reinforcement
holds them all in the system, and only the lead of a gate arrival gets the
depart heading. Before this stage a flët that can have escorts is refused.

**One pass or several.** With `any` set, decision, steering and fire control run
one after the other (`ai2::npc_passes`), never as `npc_block`. A follower's
decision reads whether its leader is departing or jumping, and a leader that
flees starts its jump in steering, so a fused loop would show it to the
followers after it in entity order one decision early. `fleet_flee` has exactly
that (fused, it diverges at tick 9). The travel block is cut after GravitySystem
(`travel::travel_block_split`): FormationCarry reads the leader's velocity
there.

WeaponsSystem works on the ship parts outside the World; a bay (it inserts a
ship) and point defense (it asks who is whose enemy, which reads NPC state)
put them back around their fire call.

**Refused at load:** the components in `escorts::UNSUPPORTED_GENESIS_ESCORTS`
(among them ControlledBy, PlayerEscort, EscortOrders, EscortLanding,
MissionShipComponent, and a genesis bay fighter or returning ship); Formation
or EscortCommand keys not listed in `parse_genesis` (`dockAt`);
and an escort count that is not a whole number from 0.

**A captured lead.** `reassignCapturedWing` (`ai2/plunder.rs`, on
NpcHulkCaptured) goes over ships only: the prize's shots in flight name it too
and keep their Source, Owner and firing group (#481). Its bay fighters shed the
bay and depart as AI 3; `EscortState::launched` remembers what such a ship keeps
(no entity name, MultiplayerData 'sim'). `escort_capture` captures two leads
with missiles, submunitions and a fighter out.

Scenes: `escort_formation`, `escort_commands`, `escort_jump`,
`bay_launch_dock`, `bay_return`, `bay_unmounted` (a fighter docks after its bay was sold), `bay_orphan`, `bay_ammo`, `pd_fighters`,
`pd_proximity`, and spawned fleets: `fleet_spawner`, `fleet_jump_in` (carrier
leads and escorts), `fleet_gate`, `fleet_reinforcements`, `fleet_flee`; `escort_capture`; and `bay_defenders` (a
defence fleet's disabled fighter is charged to nobody). The real fight's features have scenes of their own (below). NPC specs take `formation: {leader, slot}`, `firingGroup` and
`command: {command, target?}`. `ts_harness/escort_coverage.mjs <ts_trace>`
counts what a run exercised (launches, dockings, orders, orphans, point
defense shots by prey). Soak: `ai_soak.mjs ... --escorts --bays`, on top of any
other options (with `--encounters` flëts bring escorts, some leads carry bays).

#### The real fight's features

What the unmodified real-data fight (`bench/real_probe.mjs`) needed beyond the
above. None is a system of its own, so there is no stage of its own either: a
stage is recognised by its system order (`sim::stage_of`), and this one's is
the escorts stage's. The union stage has them (`Stage::has_escorts`); the older
stages still refuse them.

| TS | Rust | notes |
|---|---|---|
| npc_formation.ts `steerInertialessFormation`; escort_command_plugin.ts attack and hold, bay_fighter.ts `steerHome` of an inertialess hull; inertialess_steering.ts `steerInertialessTo` with standoff and heading | `formation.rs`, `escorts.rs`, `bays.rs`, `ai2/steer.rs` | |
| lost_leader.ts | `lost_leader.rs` | runs only if some hull can cloak (`data.ai2.cloaks`) |
| npc_cloak.ts `updateNpcCloak`'s leader and follower branches, area cloaks, escort_cloak.ts, cloak_plugin.ts's held drain, the flock exception of the dropped target | `ai2/cloak.rs`, `cloak.rs` | the clauses of a player's flock are false: refused |
| jamming_plugin.ts `MissileJammingSystem` whole: four jam types, the Seeker bits, the five steers, decoys (parent, rocks), interference | `projectiles.rs` | the system's `systemInterference` is in the bundle; every decision draws its six numbers as in TS |
| fire_weapon_plugin.ts `nearestValidSubTarget` | `weapons.rs` | Flags2 0x0010 |
| death_plugin.ts KnockbackSystem's negative Impact, latched per shot (`TractorShot`) | `combat::tractor` | shots, blasts and beams |

Traced in this stage only (`stageFields.escorts`): `TractorShot`,
`CloakActiveComponent.held`, and the NpcComponent keys of cloaks and lost
leaders. State: four more `NpcExtra` fields, `ProjectileExtra::tractor_pulls`.

Scenes, one per feature, 6 × OK, reduced = full: `real_inertialess`,
`real_lost_leader`, `real_escort_cloak`, `real_jamming`, `real_sub_nearest`,
`real_tractor`. `ts_harness/real_coverage.mjs <ts_trace>` counts what a run
exercised. Soak: `ai_soak.mjs ... --real-fleets --real-weapons`, on top of any
other options, off by default.

Still refused: every component of a pilot.

### Player stage (`player` stage)

`slices.json` `player` = escorts + 26 systems (156; `sim::SYSTEM_ORDER_PLAYER`),
ships flown by players (wave 4, track P). Code: `systems/player/`: `mod.rs`
(step, load, refusals, who is a player's, folding), `input.rs` (records),
`world_input.rs` (inputs that act on the world), `control.rs` (weapons, helm,
death), `aggression.rs` (who attacked whom, strays, police, letting go),
`plunder.rs` (what a plunderer spares and takes), `nav.rs` (stellar targets,
landing, autopilot, routes, jumps, gates), `ship.rs` (target keys, cloak,
self-destruct, debug keys, bombs), `cargo.rs` (holds, jettison, jünk),
`outfits.rs` (outfits gained and lost in flight), `board.rs` (boarding),
`own_fleet.rs` (boarding and taking escorts), `hail.rs` (hails, bribes,
tribute). State: `PlayerState` (`groups.rs`), one row
per player's ship; `Components::player` is set exactly when the TS ship has
ControlledBy. `World::aggression` holds the AggressionComponents,
`World::control_ticks` this tick's control events.

**Cost where unused.** Every hook in another module starts with
`player::any(w)` (is there a row?) or tests `c.player`. Hooks are marked
`// player-track hook`.

| TS | Rust | notes |
|---|---|---|
| `applyInputRecords`, `applyControlEvents`, `applyAnalogControl`, `applySetTarget`, `applySetTurretAim` | `player::input` | |
| HoldControlReleasesSystem, ApplyHeldControlEventsSystem | `player::step`, `Event::HeldControl` | ControlTick runs ahead of the step's systems; the held releases land right behind StepEvent, before anything a system emits |
| ControlPlayerWeapons, ActiveSecondary cycling | `control::control_player_weapons` | uses `weapons.rs` fire paths |
| ControlPlayerShip | `control::control_player_ship` | digital, analog, `pointTo`, afterburner, strict play |
| SetControlledShipSystem | no-op | writes PlayerShipSelector only, which is peer-local and not hashed |
| PlayerDeathSystem | `control::player_death_system` | respawn at the middle; NoRespawn |
| AggressionDamageSystem, AggressionSweepSystem, `pacifiedFrom`, stray_fire.ts, piracy_police.ts, let_go.ts | `aggression` | records and rating: `reputation.rs` (missions stage) |
| `npcPlunderCredits`, `npcPlunderCargoPlan`, `plunderArmorFloor` | `plunder` | the fleet's pool: player_escorts |
| `considerPlayerCall`, ReinforcementCalls, inhibitors | `encounters.rs` | the day is the calling pilot's GameDate, else 0 |
| `passesThrough` (ImmuneToPlayer) | `player::passes_through` | shots, blasts and beams |
| SelectStellarSystem, AttemptLandingSystem, AutopilotSystem, AutopilotEndSystem, AutopilotLandedSystem | `nav` | |
| JumpRouteProvider, JumpRouteReconcileSystem, PlayerJumpControl, JumpFromSystem | `nav`; the sequence itself is `travel::jump_sequence_at` | what InitiateJump starts for a flock: `player_escorts/leave.rs` |
| GateDepartureSystem, GateArrivalSystem | `nav` | |
| FoldStateProvider, FoldAdvanceSystem | `player::fold_systems` | any hull that unfolds to fire, NPCs and bay fighters too |
| ChooseTarget, CloakControlSystem, SelfDestructSystem, DebugCheatSystem, bombs | `ship` | |
| JunkUpkeepSystem, `jettisonCargo` | `cargo` | |
| BoardingGateSystem, BoardingActionSystem, BoardingLandingResetSystem | `board`, `own_fleet` | |
| `hail` (`applyHail`), tribute.ts, dominated.ts, DefenseFleetSystem's launch | `hail`, `encounters.rs` | |
| `addEntity`, `removeEntity`, `removePeer`, `roomSeed`, `roomRules`, `roomSpeed` | `world_input` | |

Refused at load, by name: what of a player's ship is not in `PLAYER_COMPONENTS`
(under `missions` also `missions::PILOT_COMPONENTS` and `reputation::CARRIED`),
and what "Seams" below lists.

ReturnToQueue (`core/return_to_queue_plugin.ts`) is not ported: it hands a removed shot's
JavaScript objects back to a pool. No state of the simulation depends on it.

**Seams.** What crosses between the simulation and its host, and how:

| what | direction | as |
|---|---|---|
| a landing, a finished jump, a gate or wormhole transit | out | LandEvent, FinishJumpEvent, GateTransitEvent. On a jump or transit the ship is deleted; a landed one stays until the host's `removeEntity` |
| the ship after it, in this system or another | in | `addEntity`: a whole encoded entity |
| a pilot disconnects | in | `removePeer` |
| an escort that goes along | out | EscortJumpEvent, EscortLandedEvent; it comes back by `addEntity` |
| what a boarding, hail or landing attempt tells the pilot | out | LandingBlocked/Cleared/Request, BoardingBlocked, BoardGrant, BoardingRepelled, PlunderSelfDestruct, sounds: display only, nothing in the simulation reads them, so they are told where they are emitted (`sim::outbox`) and not queued |
| a stellar dominated or let go | out | StellarDominated: the client answers with `stellarSetString` (missions stage) |
| the room's seed, rules and speed | in | `roomSeed`, `roomRules`, `roomSpeed` |

The Rust core emits no events to a host yet: what the host needs is in the
state (`JumpSequence`, `GateArrival`, a deleted ship, `SentHail`...), and a real
host must be given a queue of the events above.

The ship of an `addEntity` is read from the record: `sim::wire` decodes the entity as TS's serializer does (its codecs, taken apart, are
`wire_shapes.json`; `ts_harness/wire_shapes.mjs` writes and checks them, and `--try` breaks thousands of entities and compares), and
`player::arrival` loads and completes it. The bundle's `added` has each such ship as TS decoded and derived it. Only `nova_sim derive` reads that,
to compare the two, all of the state.

**Ships that come in.** Whatever way a ship comes (spawned, launched, sent by an
input), it is put in as `deriveEntityComponents` leaves it, and its next step
gives it what TS's Provide systems would, each part if it is without
(`systems/derive.rs`). What a first step does is not looked at beforehand: a
pilot who jumps in comes with a `JumpSequence` in the stage `arriving`, which that
step ends (scene `arrive_by_jump`). The bundle still has each such ship one step later as TS
has it (`provided`); only `nova_sim derive` reads that, to compare
(`sim::derive_check`): the engine plays its own whole step with the ship alone in
the room that the harness had for it (`alone`), and must then hold the same, to
the bit. It leaves no ship out without a word: one that is turned away
is an error unless the scene says why it is right (`refusedShips`, a part of each reason). `parity.sh`,
`tiny.sh` and every soak run it, and `tiny.sh` and the soaks also run everything with all
flags on (`allFlags`), which is what finds a rule missing in `sim::flags`: `flags::check` asks the same
function as `turn_on`, and finds only a place that forgot to ask.

**Whoever brings an oütf asks why it may not come** (`scene::check_outfits`). An oütf whose mounts cannot be read
(more than 64 of a wëap) stands in `GameTables::outfit_mounts` without them, and the reason only in `outfit_support`: read
the table without asking, and the ship is without its guns and nobody says so.

**Refused**, by name. At load, but an input in the middle of a room is dropped (NO_PANIC.md, "Refused in mid-room"):

- any component of a player's ship not in `PLAYER_COMPONENTS`; the later stages add theirs
  (`player_escorts::PLAYER_COMPONENTS`, `missions::PILOT_COMPONENTS`, `reputation::CARRIED`: SystemLegalRecords, CombatRating,
  Missions, ranks, ControlBits). `mission:` cargo before the missions stage;
- `removeEntity` of a stellar or of the system's singleton;
- a spawn table that reads more than 64 control bits; MultiplayerData.owner other than the ship's peer;
- before the `player_escorts` stage: a player's bays (a përs' gift of one too), anything in a player's flock,
  `captureShip`, `escortAction`, `refundFighter`;
- before the missions stage: `captureShip` with set strings, or without `escort: true` (the pilot moves over into the prize);
  `acceptMission`, `refuseMission`, `abortMission`, `stellarSetString`, `missionSetString`, `nebulaExplored`.

(Taken since this list was first written: `roomRules` that change `limits` or `pointDefense`, PROGRESS.md, item 3; `escortAction` and
`refundFighter`, scene `escort_orders_by_hail`; an escort that comes by `addEntity`.)

Before the missions stage no pilot has a combat rating, so every tribute demand
is laughed at; there `pilot_tribute` has them answered.

Scenes, flying and fighting: `player_fight`, `player_controls` (retimed records,
analog, strict play, afterburners), `player_turrets`, `player_death`,
`player_plunder`, `player_reinforcements`, `player_inhibitor`, `player_wanted`
(strays, police, the sweep), `player_immune`. Travel: `player_land`,
`player_autopilot`, `player_jump`, `player_jump_cancel`, `player_gates`, `hole_unlinked`, `gate_answers` (what a gate and a station say, cleared, asked and refused). The ship: `player_fold`,
`player_cloak`, `player_targets`, `player_hold` (jettison, jünk, bombs).
Encounters: `player_boarding`, `person_captured`, `person_brought` (a pilot jumps in with a hired escort and a person of another system), `grant_bay` (a bay for a gift), `player_hail`, `player_tribute`, `player_many_stellars`. The world:
`player_arrive`, `player_room`, `player_latch`, `player_call_day`; `arrive_press` (a key, or an input, on the very
tick a pilot comes in, with what other rooms' providers gave the ship and without); `arrive_arsenal`
(every kind of weapon, fired by pilots who flew in), `arrive_carrier` (their bays). With a flock
(`player_escorts` stage): `player_flock_jump`, `player_flock_land`,
`player_flock_gate`, `player_flock_board`. `ts_harness/player_probe.mjs` prints
how a scene's player state changes, `player_coverage.mjs` counts it from a
trace. Soak: `ai_soak.mjs ... --player`, on top of any other options, and
`--voyages` on top of that (`player_voyage_soak.mjs`: pilots who land, jump, take
gates, board, hail, cloak, jettison, leave and come back).

### Player escorts stage (`player_escorts` stage)

`slices.json` `player_escorts` = player + 5 systems (161;
`sim::SYSTEM_ORDER_PLAYER_ESCORTS`): a player's flock (wave 4, track E). Code:
`systems/player_escorts/`: `mod.rs` (marks, payroll, identity, reattaching, the
flight to a stellar, loading), `orders.rs`, `pool.rs` (the fleet's cargo),
`leave.rs` (the player goes), `tests.rs`. State: the group
`FleetState` (`Components::fleet`), a row per escort and per player who has or
had one.

**Cost where unused.** Hooks in other modules start with `player_escorts::any(w)`
(is there a row?) or run only for a player's ship, and are marked
`// player-escorts-track hook`.

| TS | Rust | notes |
|---|---|---|
| MarkPlayerEscorts, `playerEscortLink`, `carriedEscortFields` | `mark_player_escorts`, `link`, `marked` | none for a mission's ship or its wing |
| EscortPayroll, EscortIdentity, EscortReattach, EscortLanding (`steerToStellar`) | `mod.rs`, same names | EscortLandedEvent is read by server and clients only: the ship just goes |
| OrphanedPlayerFighter | `orphaned_player_fighter` | |
| EscortCommandInput, `escortCategoryOf` | `orders::escort_command_input` | runs on the player's control events, behind ControlPlayerWeapons |
| EscortOrders (turrets held to the player's target) | `orders::restricted_to`, hook in `formation.rs` | |
| ship/fleet_pool.ts, fleet_holds.ts, FleetCargoEscortDeath, `escortDisabledLeavesFleetCargo` | `pool.rs` | hooks: `combat.rs` (disabled, dead), `asteroids.rs` (scoops), `player/plunder.rs` (robbed) |
| a player's bays: launch, recall, dock, refund; ReturnHomeSuperseded under a player's order | `bays.rs` (hooks) | ids `<system>:bay:<peer>:<n>`; the fighter gets the carrier's MultiplayerData owner |
| `isInFlock`, `flockPlayer`, `flockParent`, protectees, the spawner's count, "an escort's hulk is spent" | hooks in `hostility.rs`, `npc.rs`, `spawn.rs`, `ai2/` | |
| FighterJumpRecall, EscortFollowJumpBegin, EscortDepartJump, EscortFollowJump, EscortLandOrder, EscortFollowGate | `leave.rs`: `recall_fighters`, `follow_jump_begin`, `depart_jump`, `follow_jump`, `land_order`, `follow_gate` | the first two ahead of EscortReattach (`before_formation`), the rest from `player/nav.rs` on InitiateJump and LandEvent |

Refused at load, by name: `mission:` cargo in an escort's hold (not under
`missions`); an escort's release, sale or upgrade (`escortAction`,
`refundFighter`); ReinforcementCalls of another system.
A player's id in an escort's marker, formation or firing group may name somebody
who is not there (`note_leaders`).

NPC options in a scene (`scene_world.mjs`, `applyPlayerEscortNpc`):
`hiredBy: <player uuid>` with `slot` and `owner: <peerId>` gives what
`buildHiredEscort` gives a hired ship; `components: {name: encoded}` sets any
serialized component after that, and `null` leaves out one that `hiredBy` would
set. Genesis is the world after one step: a copy removed by EscortIdentity then
is not in it.

Scenes: `player_orders`, `player_bays`, `player_orphans`, `player_fleet_cargo`,
`player_scoop`, `player_payroll`, `player_rejoin`, `player_landing`,
`player_flock`, `player_left_wing` (`removePeer` with fighters out that no marker
reached, their carriers' players being gone). `ts_harness/player_escort_coverage.mjs <ts_trace.jsonl>` counts
what a trace exercised. Soak: `ai_soak.mjs ... --player --player-escorts`
(`playerEscortsSoakScene`, its own stream), on top of any other options.

### Player scenes and inputs

The format for every wave-4 track. It carries what the TS simulation receives,
unchanged, so a new input kind needs Rust code but no format change.

**A player in a scene** (`ts_harness/player_scene.mjs`, `insertPlayers`):

```
"slice": "player",
"players": [{ "uuid": "player0", "peerId": "alice", "shipId": "nova:129",
  "x": 0, "y": 0, "rotation": 1.2, "vx": 10, "vy": 0,
  "outfits": [["nova:128", 3]], "cargo": [["cargo:1", 4]],
  "fuel": 60, "shield": 0, "armor": 1,                       // all optional
  "pilot": { "Credits": {"credits": 900}, "StrictPlay": {} },
  "keys": [["accelerate", 10, 400]],
  "inputs": [[2, {"kind": "setTarget", "target": "npc0"}]],
  "random": {} }]
```

- The ship is built as the client builds a pilot's (`makeShip`, ControlledBy
  `{peerId}`, MultiplayerData `{owner: peerId}`, no DeathAI). `peerId` defaults to
  `peer-<uuid>`. Players are inserted right after `ships` (before `npcs`, unless
  `npcsFirst`).
- `pilot`: any other component of the ship, by TS name (`JumpRouteComponent`), in the engine's
  wire encoding (SerializerResource). Missions, legal records, ranks, a jump
  route, control bits or orders go here. A name that has no serializer, or does
  not decode, throws. Rust must accept it too: add it to `PLAYER_COMPONENTS`
  and read it in `player::parse_genesis` (or your own parser).
- `keys`: `[action, from, to]`, held for ticks `from <= t < to`; `to === from` is a
  tap within one tick. `inputs`: `[tick, SimulationInput]`, verbatim, any kind.
  `random`: a pilot at random controls (odds: `fire`, `target`, `analog`, `relay`),
  from a stream of its own.
- `scene.localPeer`: the peer this world runs for. Leave it out (a server's
  world) unless a peer-local branch is what you test.

**The stream** (`inputs.json`, next to `frames`):

```
"records": [{ "tick": 0, "peerId": "alice", "seq": 0,
              "inputs": [{"kind": "control", "events": [{"action": "accelerate", "state": "start"}]}] }]
```

- These are the engine's InputRecords (`communication/simulation_input.ts`), the
  objects RollbackSimulation applies. All 24 SimulationInput kinds fit: `control` with any
  of the 79 actions (hyperjump, land, board, escort orders, selfDestruct, cloak...),
  `autopilot`, `setPlanetTarget`, `setJumpRoute`, `hail`, `escortAction`,
  `captureShip`, `acceptMission`, `addEntity`, `removeEntity`, `roomRules`...
- `tick` counts from 0 and names the frame: record `t` is applied after
  `frames[t]` and before the step from tick `t` to `t + 1` (`InputLog::apply`).
- Within a tick: by `peerId` (UTF-16 order), then `seq` (any safe integer), as `applyInputRecords`. No `peerId` is the room's own host;
  `null` is a peer that nobody is.
  Each input finds its ship by ControlledBy.peerId at that moment; no ship, no
  effect (after a NoRespawn death, say). A peer of no player in the scene is skipped.
- Control states: `"start"` pressed, `"repeat"` or `true` still down, `false`
  released. An action touched twice in one tick is seen pressed for that tick
  and settles behind StepEvent; two records of one peer on a tick do that.
- Handled so far: every kind but those listed under "Refused" in "Player stage", and
  in the missions stage `acceptMission`, `refuseMission`, `abortMission`,
  `missionSetString`, `nebulaExplored`, `stellarSetString`;
  the actions in `player::key::HANDLED`; in the `player_escorts` stage also the orders (`key::ORDERS`: `attack`, `defend`,
  `formation`, `holdPosition`, `returnToBay`, `escortRestrictFire`,
  `escortSelect*`; `random: {orders: <mean ticks>}` draws them). Any other is
  refused at load by name, even if it would do nothing.

**To add an input kind**: a variant of `player::input::Input`, its arm in `parse`
(resolve names and check shapes there: loading may fail, applying may not) and its
arm in `apply_records`. **To add an action**: its bit in `key` and in `HANDLED`, and
the code that reads it (`Controls::down` / `started`). It then also belongs in
`PHASE1_KEYS`, which lists what a random pilot may press.

`parity.sh`, the rollback checks, the native runner and the native bench apply
records through `InputLog::apply`; the wasm harness through
`apply_player_records(t)` (`apply_recorded(t)` applies frame and records).

### Missions, reputation, NCB, economy: what runs in the simulation (map)

What of `nova_plugin/{missions,reputation,ncb,economy}` (oracle `636ebbb2`) a
simulation step runs. "Client" is the owner's own client: landed screens,
dialogs, the display. It never writes the simulation; it sends an input record.

| TS | runs | Rust |
|---|---|---|
| `missions/mission_ship_plugin.ts`: MissionShipTrack, MissionShipDeath, MissionShipDeparture, MissionShipCleanup | **simulation** | ported (`missions` stage) |
| the same file: MissionPlayerDisabled, MissionPlayerDeath (`failIfPlayerDisabledOrDestroyed`) | **simulation** | ported. The TS queries ask only for Missions, not for a pilot |
| `player/mission_ship_state.ts`, `mission_ship_component.ts` (the objective's transitions, `swornFoeOf`, the components) | **simulation** (called by the above and by the AI) | ported |
| `missions/mission_ship_change.ts` MissionSystemMoveSystem | **simulation**, a pilot's ship only | ported (`input::system_moves`, with the escorts it sweeps up). `applyShipChange`: ported (`derive::rehull`) |
| `encounters/boarding_plugin.ts` MissionPlayerPlunderedSystem, `rescue_board.ts`, `plunder_spare.ts` | **simulation**, a pilot's ship only | ported; `rescue_board` is `missions/boarding.rs`, called by `player/board.rs` |
| `npc/contraband_scan.ts`, `contraband.ts` (`failIfScanned`, fines, records), `contraband_target.ts` | **simulation** | ported (ai2; the verdict on a pilot: `contraband.rs`) |
| `missions/mission_accept.ts`, `mission_ship_release.ts`, `mission_set_string_record.ts`, `nebula_explored_record.ts`, `encounters/tribute.ts` `applyStellarSetString` | **simulation**, but between steps: they apply an input record | ported (`missions/input.rs`) |
| `missions/mission_ship_spawn.ts` | client: builds the ships that the accept record carries | not simulation |
| `missions/mission_{offer,accept_offer,availability,context,stellar,text,payval,landing,transitions,machinery,set_strings,auto_abort,map_marks,ship_logic}.ts`, `cron_logic.ts`, `player_contribute.ts` | client: offers, landings, crons, pay and set strings run on the pilot's own copy while landed (`spaceport/mission_session.ts`) or for a dialog in flight | not simulation. (`mission_cargo.ts`: the cargo key and the room check are used by the tracking system: ported) |
| `reputation/reputation_plugin.ts` DamageAttribution, AttributionReset, KillCredit, DisableCredit | **simulation** | ported (`ai2/credit.rs`; `chargeCrime` and the rating: `reputation.rs`) |
| `reputation/system_records.ts` `applyCrime`, `reputation.ts`, `ncb/rank_logic.ts` `revokeRanksForCrime` | **simulation**, when a pilot is charged | ported (`reputation.rs`): kills, disables, scans, stray fire's damage, boardings, and the murders a tribute demand is charged as. **An NPC's kills and disables change no record**: SystemLegalRecords and CombatRating are only ever on a pilot's ship, and the systems skip a root without them |
| `reputation/govt_disposition.ts`, `local_law.ts`, `iff_scrambler.ts`, `iff_plugin.ts`, `stellar_clearance.ts` (StellarAutoClearance) | **simulation** | ported; a pilot's landing clearance in `player/nav.rs` |
| `reputation/hail.ts` | both: the dialog, and `encounters/hail_plugin.ts` `applyHail` between steps | `applyHail` ported (`player/hail.rs`); `assistWillingness` as it is (#478) |
| `ncb/ncb_plugin.ts` | registers ControlBits, ActiveRanks and AggressionSuppressGovts; no system | the components: `World::pilots` |
| `ncb/ncb.ts` | client: every test and set string. **No step evaluates or sets a bit.** The one reader in the simulation is `spawn/spawn_bits.ts` (the pilots' bits choose the spawn table) | ported (`spawn.rs` `SpawnTests`, `SpawnBits`): the bundle holds each test parsed; the first pilot to enter latches its bits, a `roomSeed` lets the next one |
| `ncb/desc_text.ts`, `control_bit_namespaces.ts` | client, or while the data is parsed | not simulation |
| `economy/price_events.ts`, `trade_logic.ts` | client (the trade center); `economy/index.ts` has no plugin. **There are no price events in the simulation.** | not simulation |

Of the 170 systems, eight are missions', all ported here. Reputation's (the four of
`reputation_plugin.ts`, StellarAutoClearance) were in already; NCB and economy
have none. The one system of the 170 with no counterpart in Rust is ReturnToQueue
(`core/return_to_queue_plugin.ts`): it gives a removed shot's JS object back to a pool
and changes no state.

**The seams.** What crosses between the client and the simulation, and as what:

| direction | what | carried by |
|---|---|---|
| client to sim | a mission accepted, in flight or landed: the ActiveMission itself (encoded), its ships ready built (with MissionShipComponent, PendingMissionJump, `systemHold`), and the start's outcome already worked out: credits, date, bits, ranks, outfits, cargo and record deltas, missions started or ended, a hull change or system move | input `acceptMission` (`applyAcceptMission`; ships pass `authorizeMissionShips`) |
| client to sim | a mission refused; aborted; a ship-done or on-failure set string run in flight; a nebula explored; a stellar's set string | inputs `refuseMission`, `abortMission`, `missionSetString`, `nebulaExplored`, `stellarSetString`: deltas of the same kinds |
| client to sim | the cargo dumped in flight: missions whose cargo was aboard fail (`failCause` 'jettison') | input `jettisonCargo` (`ship/jettison_cargo.ts`) |
| client to sim | a bribe, fuel, assistance, a surrender demand | input `hail` (`applyHail`) |
| client to sim | the pilot's ship after landing: Missions, Credits, SystemLegalRecords, CombatRating, ControlBits, ActiveRanks, cargo | input `addEntity` (the takeoff's insert) |
| a leaving peer | `ownerDisconnected` set on its mission ships, so cleanup keeps them | `communication/peer_departure.ts`, between steps |
| sim to client | the objective's state: `satisfied`, `complete`, `failed`, `shipDonePending`, `arrived`, `live`; `autoAbortPending`, `failed`/`failCause`, `cargoLoaded`; Credits after a rescue | components (Missions, Credits) in the state the display reads; the client then runs the set string and sends the record above |
| sim to client | MissionSystemMoveEvent, RescueBoardedEvent, MissionCargoRetrievedEvent | events, a pilot's only |

An aborted mission's ships (`releaseAbortedMissionShips`, between steps) become
`untethered`, lose their `missionGoal` or `rescue` hold, leave the owner's wing
and depart 11 s later. The Rust systems already treat such ships right
(`mission_jump_in`, `mission_cleanup`); the release itself is
`missions::input::release_ships` (scene `mission_abort`).

**Seams left** (the player track's are filled: `player/{board,cargo,hail,nav,own_fleet}.rs`):

| what | whose | what happens now |
|---|---|---|
| a live engine's records: their ships must be staged and their strings interned as they arrive (`missions::input::load_ships`, `parse`) | bridge | scenes do it at load |
| ContrabandScanEvent, PlayerPlunderedEvent, MissionSystemMoveEvent, RescueBoardedEvent, MissionCargoRetrievedEvent | display | not emitted: nothing in the simulation reads them |

### Missions stage (`missions` stage)

`slices.json` `missions` = player_escorts + the eight mission systems (169
systems, `sim::SYSTEM_ORDER_MISSIONS`): the union stage, the last in the file. Code:

- `systems/missions/`: `mod.rs` (load, refusals, the systems), `state.rs`
  (`MissionState`, the objective's transitions, its codec), `input.rs` (the
  input records), `boarding.rs` (what boarding, jettisoning and landing do to
  missions; called by the player track's `board`, `cargo` and `nav`);
- `systems/reputation.rs`: a pilot's records per system, rating, ranks,
  suppressed gövts, bits, date, names, notices; crimes and what NPCs make of them;
- `systems/contraband.rs`: a scan's findings and verdict.

**State.** `MissionState` is a group table with a row only for the ships that
have some of it: `ship` (MissionShipComponent), `jump` (PendingMissionJump),
`credits`, `log` (Missions). The log is a fixed 16 missions and 128 tracked
ships per owner (more is refused at load; the entries of all missions share
one list, each mission's in its map's order). What no system writes is static, in
`Data::missions`. The log's entries are not part of `MAX_ENTITY_BYTES`, which
every snapshot carries as padding: the codec makes and checks room for them
itself (`Wr::more`, `Rd::more`).

**A pilot** is `World::pilots`: an entry per player's ship with any of
SystemLegalRecords, CombatRating, ActiveRanks, AggressionSuppressGovts,
ContrabandScanned, ControlBits, GameDate, PlayerNames, PendingMissionNotices,
PendingStellarSetStrings or StellarBribes, dropped with its ship. Static law
(gövt penalties, neighbours, ränks, jünk) is `Data::law`.

**The input records.** The client has resolved the control strings; a record
carries deltas, and the ships it brings as encoded entities. The engine
completes such a ship from game data as the log is read, like an `addEntity`'s (`player::arrival`). `missionShips` in the bundle are the harness's
(`stageInputShips`), for `nova_sim derive` to compare. A uuid that names nobody is allowed anywhere.
A scene's records take a mission in short form (`ts_harness/missions_scene.mjs`
`fullMission`) and its ships as NPC specs:

```
"inputs": [[30, {"kind": "acceptMission", "accepted": {"missionId": "nova:128",
  "mission": {"id": "nova:128", "shipObjective": {"goal": 3, "total": 1}},
  "ships": [{"uuid": "g0", "shipId": "nova:129", ..., "missionShip": {...}}],
  "creditsDelta": -250, "bitsSet": [7]}}]]
```

**Cost where unused.** `missions::any` is false while nobody in the room
holds one of the four components; the systems and
hooks then return at once. Those that ask about a pilot test `World::pilots`
for being empty, or `c.player`.

**What others make of a mission ship** (hooks, marked `// missions-track hook`):

| TS | where |
|---|---|
| `swornFoeOf`: a ship with `attacksOwner` (and not aux) hunts its owner whatever its gövt thinks; stays when out of ammunition | `npc.rs`, `ai2/decide.rs` |
| the owner's side sees it as an enemy (`isIffHostile`, the escorts' hostility) | `hostility.rs`, `escorts.rs` |
| nobody plunders a mission's hulk; a mission ship sends no distress call (and draws no number) | `npc.rs` |
| an escort whose order is done stands down to protecting, not to formation | `escorts.rs` |
| a ship still in hyperspace has no MovementState: no movement provider, no hull until it arrives (`missions/mod.rs` gives it and poses it), not the legacy AI's target, not a player's either | `ship.rs`, `ai2/legacy.rs`, `player/input.rs` |
| the protector of a pilot (ShipBehav 1) fights whoever attacks the pilot's side and never that side; a protectee's keepers; no brain of a pilot's side turns on it | `npc.rs`, `ai2/decide.rs` |
| a pilot's records, ranks and scan marker decide who attacks it on sight | `npc.rs`, `hostility.rs`, `ai2/decide.rs`, `ai2/stellar.rs` |
| a pilot's escort without a cloak is of its flock | `ai2/cloak.rs` |
| in a pilot's flock: takes its orders, but stands down (no command) for formation and return; no PlayerEscort marker, wage, sweep on a jump, nor any for its own wing | `player_escorts/{mod,orders,leave}.rs` (`of_mission`, `commandable`) |

**Whoever holds `Missions` is the owner.** The four mission ship systems never
ask for a pilot, so the older scenes give the missions to a puppet or an NPC.

**Refused at load:** everything the player stage refuses but the components
above; on anyone but a player's ship, the pilot's components; unknown keys;
a record with a `shipChange` to a shïp that is not ported (`Data::hull_support`; the record is dropped. One that the data do not have changes nothing, and the rest of its record applies, as in TS), with an `outfitsDelta` that brings an oütf that is not ported
(`Data::outfit_support`; the record is dropped), with a sÿst, ränk or gövt that is not there, with a fractional record
delta, or with a ship whose uuid is taken; a mission ship with neither MovementState nor a
pending jump; too many missions or tracked ships.

Scenes: `mission_goals`, `mission_jump_in`, `mission_board`, `mission_cleanup`,
`mission_foe`, `mission_hulks`, `mission_many_ships`; with pilots `hulk_rescued`, `hulk_own_escort` (a boarded hulk is none), `mission_player_loss`,
`mission_robbed`, `pilot_records`, `pilot_contraband`, `pilot_alone`,
`mission_protect`; by input records `mission_accept`, `mission_abort`,
`mission_move`, `mission_accept_jump_in`; beside hired escorts `mission_flock`. Where the player's systems
meet the records and the missions: `mission_boarding` (every kind of board, its
crime, jettison, captures that owe set strings), `pilot_landing` (clearance by
record, rank and destination; hails by rank and record), `pilot_tribute`,
`pilot_spawn_bits`, `mission_leaves` (`removePeer`, a pilot that arrives with
missions), `mission_carrier_leaves` (the peer of a mission's carrier leaves
while its fighters are out: carrier and fighters lose their `MultiplayerData`); `mission_hyperspace`: ships without MovementState neither defend an
ally nor witness piracy, but are provoked with their leader's fleet and count in
the odds of a call for reinforcements. `fuse_fragments`: a shot breaks the rock
it goes off at, and a later shot's fuse in the same step sees the fragments (the
bug of soak seed 320). Specs take `missionShip`, `jumpIn`, `missions`
and `credits` (`ts_harness/missions_scene.mjs`). `mission_coverage.mjs
<ts_trace>` counts what the missions did. Soak: `ai_soak.mjs ... --missions`;
with `--player` the pilots get records, ranks, jünk and missions of their own,
and random mission records; `--player-escorts` adds hired escorts, some with jünk;
`--voyages` makes some of the hulks alongside a mission's, and some captures owe set strings.
A soak or scene must not have a mission ship that cleanup deletes on the genesis
step while something in the genesis state names it (a FiringGroup, a turret's
target): the loader refuses a name it does not know.

### wasm ABI

`crates/sim_wasm` exports plain functions over linear memory (see its doc
comment): load a bundle, or the game's tables (`load_tables`) and then any number of rooms on them, one
after the other (`load_room`; [DESIGN_TABLES.md](DESIGN_TABLES.md)); write 4 input bytes per ship per tick (turn i8, flags u8, target i16 LE) into
`input_buffer()` then `apply_input_buffer()`, `step()`, `snapshot(slot)` /
`restore(slot)`, `display_state()` (per entity: key, kind, x, y, rotation as
f64s), `digest()` (the whole-state digest as a u32), and `trace_line()` /
`digest_line()` for parity. `ts_harness/wasm_engine.mjs` wraps it
for Node and workers. The game's own wrapper is
`packages/nova/src/rust_engine/rust_core.ts`; what must never be done with the engine
(which records when, which slot may be forgotten, nothing after a trap) stands at its head.

### Profiling

`cargo build --release -p cli --features systime` puts a wall-clock timer
around every system call in `step` (and a few inside CollisionSystem);
`nova_sim profile <bundle> <inputs> [reps]` runs the scene from genesis
`reps` times and prints the per-system time per tick. The feature is off in
every other build (the benchmark's included); without it `profile` prints
only the total.

## Scope

In: data parser for ships/weapons/outfits (differential test vs novaparse),
flight, weapons (projectiles, guided), collisions, damage, shield/armor,
disable/destroy, the thin NPC AI slice (AI 3 warships, see "AI slice"),
ship and outfit state (see "Ship stage"), the full NPC AI (see "Ai2 stage"),
ships flown by players and their escorts (see "Player stage", "Player escorts
stage"), missions, records and ranks (see "Missions stage"), formations, escort commands and fighter bays for NPCs (see
"Escorts stage"),
snapshot/restore, parity harness, benchmark. Out: 
landed UI and everything else that runs on the client (see "Missions, reputation,
NCB, economy"), rendering, networking, building a ship from game data mid-run
(what the bundle stages excepted), and anything the scenes do not exercise
(unsupported data panics loudly rather than diverging silently).
