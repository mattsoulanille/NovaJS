# Checking the Rust engine against TypeScript, for a reader who is new here

NovaJS is a space game whose simulation is written in TypeScript (`packages/nova`, `packages/nova_ecs`). `rust/` has the same simulation in Rust, run natively and as wasm. **TypeScript is right by definition.**
From the same start and the same inputs, Rust must have the same state after every tick, bit for bit, also after it went back in time (rollback), and when it starts from a baseline (a room in mid-play, as a late
joiner gets it).

## Build

Node 22, a Rust toolchain with the target `wasm32-unknown-unknown`; at the root of the repository:

```
npm ci && npx turbo run build          # TypeScript, into dist/ (again after each change of the checkout)
cd rust && node ts_harness/own_checkout.mjs --check     # is it this checkout's TypeScript that will be asked?
export CARGO_TARGET_DIR=<a directory of your own>
cargo build --release -p cli                            # nova_sim, native
cargo build --release -p sim_wasm --features bridge --target wasm32-unknown-unknown
```

## One scene in both engines

A scene is a JSON file (`scenes/`, 329 of them, on the synthetic game data of `packages/nova/test_fixtures/synthetic`): ships, their outfits, inputs, what of the data is patched, how many ticks.

```
DIGEST_EVERY=1 ./parity.sh scenes/<name>.json <out dir>
```

It plays TypeScript, Rust and wasm, and compares every tick's trace and digest (a hash of the whole state), then rollbacks in several ways. A line with `OK` for each, or the first difference: tick, entity, field. Exit 0
if all is equal. In the out dir: `bundle.json` (what the engine loads), `inputs.json`, the traces of both. Copy a scene, change it, and run it the same way.

| What | How |
|---|---|
| many random rooms: seed, how many, ships, ticks | `node ts_harness/ai_soak.mjs 1 5 30 600 <out dir> --rollback --ai2 --outfits --bays --beams --subs` (all options: head of the file) |
| pilots with late records, landings, jumps, missions | the scenes `player*`, `pilot*`, `mission*`, `escort*`, `capture*`, and `ai_soak.mjs --player --voyages --missions --player-escorts` |
| joining in mid-play | `node ts_harness/scene_baselines.mjs <nova_sim> <sim_wasm.wasm> <out dir> --seed 1 --count 3 --measure scenes/<name>.json` |
| what the display is told, each frame | `node bench/bridge/check.mjs <sim_wasm.wasm> <out dir of parity.sh> --scene scenes/<name>.json --rollback` |
| broken bundles and records | `cargo test --release -p sim --test broken` |
| every weapon of a data set, fired and seen to do its work | `node ts_harness/every_weapon.mjs <nova_sim> <sim_wasm.wasm> <out dir> [--data synthetic] [--rollback]` |
| random values in the game's records, and in the data file itself (both parsers) | `node ts_harness/fuzz_data.mjs <nova_sim> <sim_wasm.wasm> <out dir> --seeds 1-20 --rollback --display --joins 0.2 scenes/<name>.json ...`; `node ts_harness/fuzz_parser.mjs <nova_sim> <out dir> --seeds 1-50` |
| shapes at the edge of what data can say: blasts below 0, beams without length or width, huge and tiny hulls | `node ts_harness/odd_rooms.mjs <nova_sim> <sim_wasm.wasm> <out dir> --seeds 1-20`; the shapes alone: `node ts_harness/collision_diff.mjs <nova_sim> 50000 <seed> --shapes` (or `--negative`) |
| how short an edge may be before the two engines part, and that data has none so short (`NO_PANIC.md`) | `node ts_harness/short_edge.mjs <nova_sim>` |
| one engine and one display kept over many rooms, with rollbacks and refusals of all kinds, against TypeScript at every message | `node ts_harness/kept_rooms.mjs <sim_wasm.wasm> <dir of rooms> --seed 1`; each room from `record_inputs.mjs` and `kept_ref.mjs` (see `kept_engine` in `tiny.sh`) |
| a display that hears nothing for a while; one that has been told as many strings as it may | `node ts_harness/display_gap.mjs <sim_wasm.wasm> <out dir of parity.sh> ...`; `node ts_harness/display_many_strings.mjs <sim_wasm.wasm> <out dir of parity.sh>` |
| three to eight pilots, the rare things that befall them in one tick; with `--values` numbers at their ends, with `--anything` records that name any thing of the room | `node ts_harness/many_pilots.mjs <seed> <scene.json> [--values] [--anything] [--loops]`, then `node ts_harness/many_check.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> <scene.json> --joiners 100,200,300`; what the engine alone refuses fails it, or is on the list of `ts_harness/refused_alone.mjs` and counted. Every ship that comes in is held against the one TypeScript completed (`nova_sim derive`), and any difference fails the room. With `--loops`: weapons that release each other |
| a log given one tick at a time as the game does, late, changed and with records that are taken out again, against the whole log | `node ts_harness/tick_records.mjs <sim_wasm.wasm> <dir with bundle.json and inputs.json> ... --seed 1` |
| what both engines at once found in a game | `node ts_harness/replay_difference.mjs <file> [--wasm]` |
| texts that are '' and numbers that are 0 in the data, which TypeScript counts as not there; where it does so | `fuzz_data.mjs` as above with `--empty`, or `--every-text` for each text field in turn; `node ts_harness/truth_tests.mjs` |
| in what two starts of one room differ | `node ts_harness/two_states.mjs <sim_wasm.wasm> <start> <later start> <tick> <out dir>`, then `diff` |
| everything that has no scene of its own | `./tiny.sh --no-scenes --seed <n>` (some 20 minutes) |

A bundle or an input that a scene can't make can be written by hand: `nova_sim run <bundle.json> <inputs.json> <trace>` plays it in Rust alone. For TypeScript's word on it there must be a scene.

## Before each hand-back

On the commit itself, after its last change, a change of checks or of a scene too:

1. `./tiny.sh --no-scenes --seed <n>` and the same with `--debug`, **whole**. A part of it run by hand does not count: a new scene fails checks that nobody thinks of beside it (twelve scenes left `load_coverage.mjs` red, and only the next steady run said so).
2. `./parity.sh` on each new or changed scene.
3. `node check_outgoing.mjs <last pushed>..HEAD`.

The hand-back quotes the last line of both runs of `tiny.sh`, with the commit. If one was not run, its first line says so. After a new scene, `node ts_harness/load_coverage.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> --write` chooses the baselines anew,
and those that are new go through `scene_baselines.mjs --at <ticks> --measure` as well, which also rolls back.

## Real play

Recorded sessions of the real client, headless, at TypeScript's own server, on the game data that is installed on this machine (stock, or with its plug-ins). **Local only:** what comes of it goes into the git-ignored `rust/out`, never into git.

```
node ts_harness/record_real.mjs stock out/final prize      # real_sessions.mjs has the names of the sessions; rooms in out/final/rooms, logs and pictures beside them
node ts_harness/replay_rooms.mjs <nova_sim> out/final/one --baselines 0 out/final/rooms/<room>.room       # one JSON line: what its log shows (`counts`, `events`), and whether Rust plays it alike
node ts_harness/real_test.mjs <nova_sim> <sim_wasm.wasm> out/final/one_test out/final/rooms/<room>.room   # the same room through all checks
node ts_harness/real_test.mjs --report out/final/one_test  # the table of any number of them
```

`<sim_wasm.wasm>` is the one with `--features bridge`; `survey.mjs` builds one without it into the same target directory, so give the two directories of their own. Rooms on stock data and on the plug-ins go into two calls of `replay_rooms.mjs`.

Every weapon of the installed data, plug-ins included, each in a room of its own (the recorded sessions fire only what the ships there carry): `node ts_harness/every_weapon.mjs <nova_sim> <sim_wasm.wasm> out/weapons/all --data installed --jobs 4`.

All checks: from the room's start, from four of its baselines, and from one tick before and after each rare event (`RARE` in `replay_rooms.mjs`). From each: every tick's digest and what became of every input against TypeScript; wasm against native;
four ways of rolling back, one with the records as late as they were in the recording; and what the display is told in each frame against TypeScript's encoder.

## What is known to differ, and where it is written down

| What | Where |
|---|---|
| what Rust refuses, at load or as an input, by name | `NO_PANIC.md`; wëaps: `PROGRESS.md`, "What of a wëap is still refused after item 3" |
| an input that is refused is dropped whole, and the step says so (`dropped`). A scene that has one names it, and TypeScript is run without it | `NO_PANIC.md`, "What a refusal depends on" |
| faults of TypeScript that are copied on purpose | `PROGRESS.md`, "TS bugs that Rust copies until TS is fixed" and "TS bugs found" |
| the TypeScript this is a port of | `PROGRESS.md`, "Oracle" |
| a captured ship's name whose 255th UTF-16 unit is the first half of a character of two: TypeScript keeps the half, Rust leaves it out. Known, not to be changed here. It is no scene that must match: `ts_harness/repro/capture_name_boundary.json` | `NO_PANIC.md`, "Text that is no value" |
| a ship whose uuid is the empty text: Rust drops the input that brings it ("names an entity \"\"") with what depends on it, TypeScript lets it in and gives its shots no owner. The same for a ship that says that it is `""`'s (`Owner`, `Source`, `PlayerEscort`, `MissionShipComponent`). No client sends one. To take it back: `scene::check_names_said` without `uuid` and `whose` | `NO_PANIC.md`, "A text that is empty" |
| an accept that would replace a part of the system (a stellar, the asteroid field, the singleton), and a ship that the server or the host would put in the place of one: dropped whole ("a part of the system"), as `removeEntity` of one is; TypeScript does it. No client sends one | `NO_PANIC.md`, "What is a part of the system stays" |
| what the display is told, and who reads it | `PROGRESS.md`, "What the display is told" |
| what in the state of a joiner may be written in another way and still be the same | `DESIGN_BASELINE.md` 6.6 |

## What is a find, and what is not

**A find:** a difference in state, digest or trace that is on none of these lists; Rust and wasm unlike each other; a rollback or a join that ends elsewhere; a crash, a trap, a loop without end; an input that a real client can
send and that is refused without being on the list, or lost without a word; a room of valid data that does not load; memory that grows without end; a wrong value told to the display.

**Not a find:** the same strange behaviour in both engines (say it, but it is TypeScript's); what is on the lists above; a refusal, with its reason, of data or records that no client and no data file can make; another
wording; speed; anything that needs a change of `packages/`; the renderer, the wire format and the game's switch to Rust, which are not built.

**With each find:** the commit, the scene or the seed with its options, the command, the first tick and field that differ, and whether it comes again when it is run anew.
