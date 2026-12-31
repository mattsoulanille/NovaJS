# rust/bench: rollback resimulation benchmark

The benchmark that decides the experiment: how fast the Rust core (wasm and
native) resimulates after a rollback, against the TypeScript engine running
**the same slice** (same entities, inputs, systems, tick count). Matthew's bar:
wasm in Chrome's worker at least 3-5x faster than the TS engine at
resimulation, or the port stops.

```
rust/bench/run_all.sh                  # everything; ~30 min on an idle box
BENCH_QUICK=1 rust/bench/run_all.sh    # short measurements, for development (~4 min)
```

It builds every variant (clean, timed), regenerates the scenes and their
inputs, runs the TS oracle per scene, checks every variant's trace against it
bit for bit, runs every engine on every scene, and writes
`rust/out/bench/results.json` (everything, incl. raw stats and environment)
and `rust/out/bench/results.md` (the tables). It exits non-zero if any parity
check or in-bench rollback check fails. Environment switches are documented at
the top of `run_all.sh` (`BENCH_SCENES`, `BENCH_HOSTS`, `BENCH_SLICE`,
`BENCH_FIRE`, `BENCH_INCREMENTAL`, `CHROME_PATH`, `WASM_OPT`, `CARGO_JOBS`).

Prerequisites: `npm ci && npx turbo run build` at the repo root, cargo with the
wasm32-unknown-unknown target, chrome-headless-shell (default: newest under
`~/.t3/tools/chrome-headless-shell`), optionally wasm-opt (binaryen; the npm
package installed user-level works:
`npm i --prefix ~/.local/lib/binaryen binaryen`).

## Stage

`gen_scenes.mjs` uses the **last** stage in
`slices.json` unless `BENCH_SLICE` says otherwise, the TS world is reduced to
that stage's systems, and the Rust engine refuses a bundle whose system order
differs from `sim::SYSTEM_ORDER`. The projectile-heavy scene (`bench50_fire`:
every ship holding primary fire, secondaries half the time) is generated
automatically once the stage's system list names a weapon/projectile system
(`BENCH_FIRE=1` forces it, `--fire-ships` sets its size). The final run is
`rust/bench/run_all.sh` on an idle machine.

## Scenes

`gen_scenes.mjs`: `bench10`, `bench50`, `bench200`: that many puppet ships
(synthetic hulls nova:128/129/133 in turn for the weapons and combat stages, 128/129/130 for flight) on a jittered 250 px grid, seeded
random headings and velocities, 600 ticks (10 s at 60 Hz). Inputs are recorded
once per scene with `ts_harness/record_inputs.mjs` (the default held-input
profile) and replayed by every engine. Everything is deterministic: the same
command produces the same files.

On the **ai** stage (a stage whose systems include NpcDecisionSystem) the
scenes hold NPCs instead: `bench10/50/200` are that many AI 3 warships
(corsair / skiff / mote in turn) of two hostile gövts (128, 129) in a
checkerboard on the same jittered grid, no input-driven ship (inputs are
empty frames), and `bench50_fire` packs 50 corsairs (two blasters and a
missile rack each) at 150 px so everyone is in range and firing within the
first second. bench200 sets `overShipCap` (200 NPCs is past the room's
110-NPC cap; see rust/README.md "AI slice"). The ship count reported
includes NPCs.

On the ship stage `dense50` and `dense110` are added: the full-simulation benchmark's crowded
fight, about 3x the TS cost of the sparse scene at 110 ships (see "Dense scenes and the full-sim gap").

On a stage with escorts `missiles110` is added: 110 ships of the same two hulls, 105 px apart in a
rock field, about 790 entities on average and 1150 towards the end. Most are guided missiles with a
proximity fuse, which can be jammed and are drawn to rocks, under flak with proximity fuses. It is
there for what a system costs per missile x rock or flak round x missile, which the dense scenes
hardly show. The same scene is `rust/scenes/missiles110.json`, for `parity.sh`: after a change to
`makeMissileScene`, copy it there again.

On a stage with players and their escorts `wings110` is added: dense110 with the full benchmark's
`--wings --player`. Ships fly in wings of three (72 of 110 in formation), every other pair of wings is
interceptors, ship 0 is a player's (no input) with its wing, and the system's ships call reinforcements,
which arrive. It is there for whose side a ship is on, asked through the flock links. It is also
`rust/scenes/wings110.json`: after a change to `makeWingsScene`, copy it there again.

## What is measured

Every engine is driven through the same protocol (`protocol.mjs`; the native
bench `native/src/main.rs` mirrors it line for line). Setup: one straight run
from genesis snapshots 8 rollback points (ticks 60 .. N-61, evenly spaced),
the restore partners, and records the reference trace at every point + K.

| measurement | one rep |
|---|---|
| `step` | inputs + one tick, consecutive ticks (restarting at point 1, untimed, before a sample that would run past the frames) |
| `snapshot` | the engine's snapshot of the current state |
| `restore_kK` | the engine's restore, alternating between point 1 and point 1 + K (each restore really changes the world) |
| `apply` | writing one tick's inputs only (wasm: into linear memory) |
| `display` | wasm only: `display_state()` copied out of linear memory |
| **`resim_kK`** | with the world at point p + K, restore p's snapshot (K ticks back on the same timeline), then K x (apply inputs + step); wasm also reads `display_state()` out once at the end |
| **`rollback_kK`** | the same, plus a snapshot after every resimulated tick: what `RollbackSimulation.rollbackTo` really does (it re-records its ring while resimulating) |
| `resim_kK_display_each` | wasm only: `display_state()` read out after every tick |

**Same timeline.** Each sample picks the next of the 8 points and first,
untimed, primes the world to p + K (restore p, run K ticks). Every timed rep
then restores p from p + K and resimulates back to p + K, which is exactly
the state `RollbackSimulation.rollbackTo` restores from. This matters for TS:
`restoreWorld` reuses entities that survive and rebuilds those that differ,
so restoring from a far-away state (the first version of this protocol
cycled points between reps, restoring ~60-480 ticks away) overstated TS
restore cost by 10-25% at K = 8/30 and ~2x at K = 1, while Rust's
`clone_from` does not care. After each `resim`/`rollback` measurement the
state after the last timed rep is compared with the straight run's trace at
that tick (`check: ok`): the timed path is also a correct rollback.

**K** (rollback depth in ticks at 60 Hz): 1 (a one-tick correction), 8 (~133 ms:
a typical late input; the depth of the engine's delayed-echo validation test,
docs/rollback_multiplayer.md), 30 (500 ms: a bad connection), 60 (1 s:
`SETTLE_WINDOW_MS` in rollback_relay.ts, the latest an input is still accepted;
the snapshot ring holds `ROLLBACK_HISTORY_CAPACITY` = 360 ticks). A frame
budget is 16.7 ms, so a rollback of K ticks has to fit in a fraction of one
frame.

### Statistics

**Figures from before 2026-12-27 can't be compared directly with later ones:**
until then the ring was not filled first, and in wasm part of its growth fell
into the timed rollbacks, more or less of it by what the load had left free.

Each measurement: a global warm-up first (every measurement's rep, round robin,
`globalWarmupMs` = 1.5 s, so all paths are JIT-compiled before anything is
timed); before it, each slot of the snapshot ring gets, untimed, every state that
a timed rollback ever puts there (`fillRing`; so each K must go into the 360
slots), so that no memory grows within a timed rollback; then per measurement
300 ms untimed warm-up, which also calibrates the batch size, then samples for 1.5 s (at least 40, at most 2000). A sample is
`batch` reps (enough for ≥ 2 ms) after one untimed `sample` hook (the point
priming above). Reps of ≥ 100 µs (`singleRepMs`) are timed one by one, so their
p95/p99 are of single reps (a GC pause shows in the rep it hit); shorter reps
are timed as a batch and their percentiles are of batch means.

**Headline statistic: the mean** (total timed time / reps). A median of
single reps skips the reps a GC pause landed in, while a batched median
spreads GC over the batch, so medians treat GC differently from scene to
scene; the mean counts it the same everywhere. Speedup = ratio of means.
`results.json` also has median, p95, p99, min, max, `n`, `batch`, `single`.

**Repeats.** The headline pair (Chrome ts-reduced and wasm) runs
`BENCH_REPEATS` passes (default 3), scene by scene, alternating which engine
goes first; the headline speedup is the median of the per-pass ratios, with
min–max. `run_all.sh` refuses a dirty tree (`BENCH_ALLOW_DIRTY=1` overrides;
the diff is saved as `out/bench/dirty.diff`) and records the CPU governor.

### GC (TS side)

Node: `PerformanceObserver` 'gc' entries, attributed to each timed region by
timestamp. Chrome: each job runs under a CDP trace (`devtools.timeline`,
`blink.user_timing`); the worker brackets every timed region with
`performance.mark` and the MinorGC/MajorGC events on the worker's thread inside
the bracket are counted (count, total and max pause, share of timed time).
Tracing does not move the timings measurably (checked with
`BENCH_CHROME_TRACE=0`: medians within run-to-run noise).

## Engines, hosts, variants

| row | what |
|---|---|
| `ts-reduced` | THE comparable TS figure: the harness world (`ts_harness/scene_world.mjs`), every system not in `slices.json[stage]` removed, ships as puppets. Snapshot and restore are the engine's own rollback primitives exactly as `RollbackSimulation` calls them: `snapshotWorld(world)` and `restoreWorld(world, snapshot, deriveEntityComponents)` (nova_ecs snapshot_plugin.ts under the game's `SnapshotPoliciesResource` policies). The rollback ring keeps 360 snapshots alive, as the game's does. |
| `ts-full` | the same scene in the full world (all systems), **NOT comparable**: the Rust slice has none of those systems. For scale only. |
| `wasm` | `crates/sim_wasm`, release (lto fat, codegen-units 1, panic abort), through `ts_harness/wasm_engine.mjs`: inputs written as 4 bytes per ship per tick into linear memory, `display_state()` copied out |
| `wasm-simd` | the same built with `-C target-feature=+simd128` |
| `wasm-opt` | `wasm` after `wasm-opt -O3` (binaryen) |
| `native-default` / `native-cpu` | `bench/native` (x86_64, single thread), default codegen / `-C target-cpu=native`. No JS boundary: inputs are applied from the parsed log and there is no display readout. |

Hosts: TS and wasm run in **headless Chrome's dedicated worker** (the fair
figure: the game runs its engine in a browser worker; module worker of a
cross-origin-isolated page, served by `bench_chrome.mjs` on a free port with
COOP/COEP) and in Node. Both TS hosts run the **same esbuild bundle**
(`build_ts_bundle.mjs`: platform browser, esm, minified, `NODE_ENV=production`,
like the game's worker bundle), built from the TS engine's `dist` output, so the
Node/Chrome difference is V8 and its configuration, not code. Each job runs in a
fresh worker (Chrome) or process (Node, native).

The TS world is built from a `SimulationGameData` (the browser worker's data
class) seeded with the whole synthetic set (`make_seed.mjs`), not from the
filesystem aggregator the parity harness uses; the trace of every TS run is
checked against the oracle's anyway. The bundle replaces the harness's Node-only
imports (node:fs serves the two JSON files `scene_world.mjs` reads at load,
embedded at bundle time; the aggregator becomes a throwing stub).

### Fairness accounting (what each side does inside the timed region)

- Same entities, same recorded inputs, same systems (`slices.json` stage = Rust
  `SYSTEM_ORDER`, enforced at bundle load), same ticks, same rollback points.
- wasm pays the JS/wasm boundary in every figure: per tick the JS side encodes
  the frame's inputs into wasm memory, and `resim`/`rollback` read
  `display_state()` out at the end (the `_display_each` rows: every tick). The
  boundary table splits these costs out. TS includes **no** display encode
  (in the game the worker packs a render frame once per presented frame, not
  per resimulated tick); native has no boundary at all.
- Both sides apply the same inputs: turning/thrust, `WeaponsState.firing` by
  fire group, and `TargetComponent.target`.
- The TS snapshot covers the TS world's whole simulation state: per ship the
  packed MovementState plus the policies' mutable components (2 per ship here),
  and the system's 4 planets and the singleton (not stepped by the slice). The
  Rust World holds only what the slice ports. At 10 ships that is ~1.5x the
  entities on the TS side for snapshot/restore; at 200 ships 2%. The Rust
  snapshot is a `clone_from` (memcpy-like); its cost will grow roughly with the
  bytes of state the later stages add, but it starts at ~2 ns per ship.
- Release builds on both sides: Rust release profile; TS minified production
  bundle. JIT warm-up as above.
- Rollback ring: both sides keep 360 snapshots (`ROLLBACK_HISTORY_CAPACITY`);
  wasm writes them into 360 slots of linear memory, so cold destinations
  count. `results.md` reports wasm linear memory and the TS heap with the
  ring full.
- Small asymmetries left in (each well under 5%, all flatter wasm slightly):
  Rust skips the `ShipPhysics` re-derive TS does after spending ammo
  (`refreshAfterSpend`) and on restore (`recordDerived`); Rust builds no
  hurtbox for the zero-damage blast of a ship under 100 t, TS does; TS
  snapshots 4 planets and the singleton (matters only at 10 ships). Left out
  of both: the state hash `RollbackSimulation`'s host computes every 60 ticks,
  and its input-map pruning per snapshot.
- Cross-check of the protocol's TS rollback against the real driver:
  `RollbackSimulation.rollbackTo` at the protocol's 8 points, K=8, 50 single
  reps each (Node, reduced world, fresh world), against Node `rollback_k8`;
  `results.md` flags a difference over 20%.
- The wasm `apply` figure ("inputs in") is JS encoding the frame into linear
  memory **plus** Rust `apply_inputs`.
- Not measured: the per-presented-frame boundary a wasm core would need in
  the game (changed components, HUD state, events for the renderer). It is
  paid once per displayed frame, not per resimulated tick, so it is not part
  of resim/rollback.

### Chrome harness

The straight-run parity trace is large: bench200's TS trace is ~509 MB at
the combat2 stage (471 MB at the ai merge 57ab93eb). The worker uploads it
in parts of ~32 MB (`/upload/<path>?part=N`, part 0 creates the file, later
parts append). A single fetch() body of ~500 MB crashed the renderer
(kernel: `DedicatedWorker trap int3`; 402 MB uploads of the same trace
passed), which showed as a `Runtime.callFunctionOn` timeout or a
`Tracing.end` TargetCloseError and a `browser.close()` that never returned.
The upload is untimed and happens before the protocol, so nothing measured
changed. A renderer crash now fails the job at once with its id;
`protocolTimeout` is `BENCH_CHROME_JOB_TIMEOUT_S` (default 1800 s; a full
bench200 TS job takes ~40 s); `browser.close()` gets 15 s, then the process
is killed. Each Chrome result has `harness: { jobWallMs, cdpTraceBytes,
cdpTraceEvents }` (bench200: ~10 MB of CDP trace).

Headroom: V8's maximum string length is 536,870,888 characters. Node's
`bench_node.mjs` still writes the trace with one `join`, which will throw
once a trace passes that (bench200 is at 95%).

## Parity

Every engine x host x variant writes its straight-run trace before timing,
compared with the TS oracle's (`ts_harness/compare_traces.mjs`, bit-exact f64):
native-default, native-cpu, wasm/wasm-simd/wasm-opt in Node and in Chrome's
worker, and the TS bundle in Node and in Chrome's worker (the seeded data path).
`results.md` lists one `PARITY` line per combination; plus the in-bench
rollback checks above.

## Preliminary results (flight stage only, 2026-12-23, shared box, load ~0.9-1.5; old protocol, superseded by rust/REPORT.md)

wasm in Chrome's worker vs TS reduced in Chrome's worker, medians (full table:
`rust/out/bench/results.md` after a run):

| scene | resim K=1 | K=8 | K=30 | K=60 | rollback K=1 | K=8 | K=30 | K=60 |
|---|---|---|---|---|---|---|---|---|
| bench10 | 19.5× | 6.0× | 3.5× | 3.0× | 25.7× | 12.7× | 10.4× | 10.2× |
| bench50 | 21.3× | 5.6× | 3.1× | 2.6× | 28.2× | 11.8× | 8.9× | 8.3× |
| bench200 | 16.4× | 3.6× | 2.1× | 1.7× | 22.0× | 8.3× | 6.4× | 10.7× |

Per-tick step alone: wasm 1.5-2.7x the TS step (bench200: 13.8 vs 21.2 µs). The
speedup comes from snapshot/restore (~150-600x faster in Rust) and TS GC; the
deeper the rollback, the more the step ratio dominates `resim`. simd128 and
wasm-opt change nothing measurable; wasm-opt shrinks the module 229 -> 179 KiB
raw (68 -> 62 KiB brotli). Clean release builds: native 5.3 s, wasm 3.2 s (-j 8).
Preliminary: flight only, and before the `apply_inputs` fix below.

## Profile of the TS reduced slice (preliminary, 2026-12-23)

`node --cpu-prof bench/profile_ts.mjs <scene> <inputs> <seed> 8 6 rollback|resim`
then `node bench/profile_ts.mjs --analyze <file.cpuprofile>` (unbundled modules
for readable names). bench200, K = 8, Node 22 (V8 12.4):

- **rollback loop** (restore + 8 x (inputs + step + snapshot)): garbage
  collector 35%, snapshotWorld + the policies' `clone`s + captureOneMutable
  ~25%, restore (`sameData` 8%, `restoreEntityFromSnapAt`, `dropUncaptured`,
  `sameOwnProperties` ...) ~16%, harness applyInputs 3%, **movement
  (updatePosition, getUnitVector, handleTurning, Vector) ~4%**.
- **resim loop** (no per-tick snapshot): restore ~38% (`sameData` alone 16%),
  applyInputs 13%, movement + Vector ~17%, ECS dispatch (`callStepBatch`,
  `getTupleForEntity`, query cache) ~6%, GC 6%.

So the simulation itself is a small part of TS's rollback cost; snapshot,
restore and the garbage their allocations create dominate. Measured
decomposition (Chrome worker, bench200, K = 8): `rollback_k8` 1067 µs ~ restore
202 + 8 x (step 22.7 + snapshot 50.4) = 787 µs, the rest GC and allocation
pressure.

**Would cheap TS fixes close the gap?** Estimates from the measured parts:

- The per-tick step alone is only ~1.5-2.7x faster in wasm than in TS on this
  slice (bench200: 22.7 vs 15.0 µs in Chrome; bench10: 1.15 vs 0.45 µs). V8
  compiles this float-heavy, allocation-light movement code well, and the
  deterministic math is software sin/cos/atan2 on both sides. An infinitely
  fast TS snapshot/restore would leave wasm only ~1.5-2x ahead at `resim_k8`
  on bench200. The resim/rollback speedup is therefore mostly
  snapshot/restore/GC, not compute; how much compute-side advantage the
  weapons/collision stages add is the open question the final run answers.
- GC is not a tuning knob: `--max-semi-space-size=64` cut Node's GC count ~4x
  but not GC time (166 ms in both runs of `rollback_k8`) or the medians: the
  360 retained ring snapshots are promoted and collected by the old generation.
  A real fix is structural: snapshot into reused buffers (a `snapshotInto`
  over pooled snapshot objects, or packing more components the way
  MovementState already is) — removes most of the 35% GC and part of the
  snapshot cost. Estimated 1.3-1.6x on `rollback_kK`, not 5x.
- `restoreWorld`'s in-place compare-before-write (`sameData`) is a large share
  of restore; for rollback nearly every compared value changed, so a
  write-always path for packed/mutable components could save perhaps a third
  of restore.
- Together, an optimistic estimate is TS rollback 1.5-2x faster. On the
  preliminary numbers that would bring the bench200 `rollback_k8` speedup from
  ~9x to ~5x and `resim_k8` from ~3.7x to ~3x (wasm with the apply fix below
  stays ~1.6x ahead of that).

## Rust-side finding: `apply_inputs` was O(n²) (fixed in the merge, 23511fd6)

`sim::inputs::apply_inputs` looks every input ship up with `World::get_mut`, a
linear scan (as the README's state layout anticipates). At 200 ships that is
5.3 µs of an 11.7 µs native tick. Prototype (not committed; the sim crate is the
porters'): try entity `i` first, fall back to the scan (identical semantics) —
bench200 native step 11.7 -> 6.7 µs, wasm (Node) `resim_k8` 128 -> 82 µs, parity
OK. Recommended for the porters; the final run should include it.

## Step performance pass (branch experiment/rust-core-step, 2026-12-23)

Base 80560df5, ship stage, the bench scenes of `gen_scenes.mjs`. Every
change keeps the output bit for bit: all 28 scenes pass `parity.sh` (six OK
lines each), `collision_diff` with random seeds, `detmath_diff`,
`refusal_names`, `cargo test --workspace`, and the soaks (20 seeds x 1200
ticks at 20 NPCs with `--outfits --arrivals --rockets --subs --ionization
--explosions --pd --cloak --beams --rollback`, 3 seeds at 110 NPCs, 10 seeds
of the plain ai soak). Native figures: `taskset -c 16-19`, before and after
alternated, median of 3 rounds.

**What changed** (only measured wins are kept):

| change | file | why it is exact |
|---|---|---|
| NPC fire control: one bearing (an atan2) per ship, computed on first use, instead of one per weapon mount | systems/npc.rs | the bearing depends only on the ship and its target |
| NpcAggression defender scan: cheapest pure tests first, the alliance tests memoized per gövt index, root(source) computed once per event, the defender's own flock root read from its row | systems/npc.rs | every test is a pure read; gövt ids are unique per index; no write in the loop changes an Owner or FiringGroup |
| NpcDecision: govtDisposition memoized per other gövt index per decision | systems/npc.rs | pure, ids unique per index |
| collision grid: integer floor and hash for cells within +-2^30 | collision/grid.rs | same cells and buckets; the f64 path stays beyond |
| pose cache across collision calls: (template, frame, angle) -> posed shapes, direct-mapped, emptied between calls past 16k vertices | collision/hull.rs, find.rs | posed geometry is a pure function of that key, relative to the hull position (TS memoizes per hull on the angle; this shares across hulls and calls) |
| colliders built straight from the World (no row vectors) | collision/find.rs, systems/combat.rs | one row->collider conversion, shared with `collision_diff`'s path |
| proximity fuse borrows instead of copying 664-byte rows | systems/combat.rs | no semantic change |

**Native per-system profile** (`nova_sim profile <bundle> <inputs> 3`,
`--features systime`; TOTAL from the build without timers, 5 reps):

| system (µs/tick) | bench10 before → after | bench50_fire before → after | bench110 before → after | bench200 before → after |
|---|---|---|---|---|
| TOTAL (no timers) | 4.47 → 4.06 | 30.50 → 26.65 | 55.82 → 49.51 | 99.51 → 84.88 |
| collision_system | 1.66 → 1.55 | 13.67 → 11.63 | 18.93 → 16.01 | 34.52 → 27.23 |
| ↳ collision.find | 1.34 → 1.33 | 9.98 → 9.55 | 14.45 → 13.82 | 23.24 → 22.56 |
| ↳↳ find.query | 0.84 → 0.82 | 8.11 → 7.46 | 10.92 → 9.98 | 17.72 → 16.63 |
| ↳↳ find.insert | 0.20 → 0.16 | 0.96 → 0.81 | 2.24 → 1.87 | 3.43 → 2.87 |
| ↳ collision.handlers | 0.09 → 0.09 | 2.96 → 1.95 | 3.11 → 2.03 | 9.17 → 4.53 |
| npc_fire_control_system | 0.47 → 0.23 | 2.98 → 1.66 | 5.99 → 3.12 | 11.66 → 6.17 |
| movement_system | 0.51 → 0.50 | 2.35 → 2.32 | 5.57 → 5.49 | 9.33 → 9.28 |
| npc_aggression_system | 0.01 → 0.01 | 1.85 → 0.72 | 1.99 → 0.63 | 7.91 → 2.17 |
| projectile_proximity_fuse_system | 0.34 → 0.33 | 1.98 → 1.77 | 3.65 → 3.18 | 6.21 → 4.88 |
| npc_decision_system | 0.08 → 0.08 | 0.62 → 0.59 | 1.93 → 1.74 | 4.87 → 4.28 |
| npc_steering_system | 0.15 → 0.15 | 0.71 → 0.73 | 1.64 → 1.63 | 3.10 → 3.09 |
| weapons_system | 0.14 → 0.14 | 0.95 → 0.97 | 1.92 → 1.87 | 3.40 → 3.36 |

**Native bench protocol** (`bench_native`, µs, means; same harness as
`run_all.sh`, base built from 80560df5). Snapshot and restore code is
untouched: the bench200 snapshot is bimodal per process in every build
(base 6.4-10.6 µs, head 6.7-9.7 µs over 17 runs, with ASLR off too, at every
malloc top_pad, and with the pose cache disabled), so its +22% here is not
attributed; the coordinator's quick_native run should recheck it.

| scene | step before → after | snapshot before → after | restore_k8 before → after | resim_k60 before → after | rollback_k60 before → after |
|---|---|---|---|---|---|
| bench10 | 4.9 → 4.26 (-13%) | 0.596 → 0.329 (-45%) | 0.807 → 0.795 (-2%) | 254 → 218 (-14%) | 283 → 250 (-12%) |
| bench50_fire | 31.7 → 27.9 (-12%) | 2.39 → 2.25 (-6%) | 4.24 → 4.15 (-2%) | 1.88e+03 → 1.63e+03 (-13%) | 2.28e+03 → 2.03e+03 (-11%) |
| bench110 | 58 → 51.8 (-11%) | 5.58 → 5.37 (-4%) | 9.5 → 9.56 (+1%) | 3.49e+03 → 3.13e+03 (-10%) | 4.44e+03 → 4.12e+03 (-7%) |
| bench200 | 104 → 88.4 (-15%) | 6.9 → 8.39 (+22%) | 15.6 → 16 (+2%) | 6.24e+03 → 5.25e+03 (-16%) | 7.64e+03 → 6.69e+03 (-12%) |

**Wasm in Node, bench110** (`bench_node.mjs`, µs, wasm median of 3
alternated runs; TS one run, for the speedup and memory line):

| bench110, Node | step | snapshot | restore_k8 | resim_k60 | rollback_k60 | memory (ring full) |
|---|---|---|---|---|---|---|
| wasm base (median of 3) | 88.3 | 8.81 | 13.8 | 5.22e+03 | 6.31e+03 | 93 MiB linear |
| wasm head (median of 3) | 78.1 | 9.02 | 13.8 | 4.62e+03 | 5.88e+03 | 93 MiB linear |
| TS reduced (1 run) | 506 | 173 | 592 | 3.24e+04 | 5.39e+04 | 138 MiB heap |
speedup vs Node TS resim_k60: base 6.20x  head 7.00x  (head vs base -11.4%)
speedup vs Node TS rollback_k60: base 8.53x  head 9.16x  (head vs base -6.8%)

Memory: wasm linear memory with the ring full is unchanged (93 MiB at
bench110 before and after, TS heap 138 MiB). The pose cache is bounded at
16k vertices (about 0.8 MB of scratch outside the World).

### TS-applicable findings (algorithms the TS engine could adopt as well)

These are findings about the current game code, not Rust advantages. The TS
is unchanged.

1. **NpcFireControlSystem** (npc_fire_control.ts) computes `npcWeaponBears`'s
   bearing, an atan2 of the target offset, once per weapon mount, although it
   depends only on the ship and its target. Compute it once per ship, lazily.
   Rust: 5.99 -> 3.12 µs/tick at bench110, 11.66 -> 6.17 at bench200.
2. **NpcAggressionSystem's defender scan** (npc_targeting.ts,
   allied_defenders.ts) runs `sameFlock(defender, source)` for every
   candidate defender, which walks flockRoot for both, and `alliedEitherWay`
   (array intersections) per defender. root(source) is loop-invariant, and the
   alliance tests depend only on the defender's gövt, so both can be computed
   once per DamagedEvent. Rust: 7.91 -> 2.17 µs/tick at bench200 (1.99 -> 0.63
   at bench110). An index of defenders by gövt would go further, but entities
   are inserted and removed between events of one tick; the per-event memo was
   enough here.
3. **NpcDecisionSystem** (npc_decision.ts) recomputes `govtDisposition`
   (array intersections) for every (deciding NPC, other ship) pair. A gövt x
   gövt disposition table (or a memo per decision) gives the same answers.
   Rust: 4.87 -> 4.28 µs/tick at bench200.

### Tried and not kept (no measured win)

- One grid for solid and PD-only hitboxes (one query per shot instead of
  two; exact by the superset argument): no change. The second query is
  cheap (warm); the first one's cost is cold node/stamp accesses and
  unpredictable loop branches (a repeated query costs 7.5 ns, the first 22).
- An occupancy bitmap in front of the 32 KB bucket table: no change (most
  query cells are occupied in these scenes).
- Mask and box of each hitbox split out of the 230-byte entry: slower.
- A sin/cos memo for `unit_vector` in MovementSystem: no change (few ships
  accelerate on a steady heading).
- Interleaving the ToroidalGrid's head/tail arrays; ToroidalGrid cells of 200,
  400 or 1000 instead of 100: no change or slower.
- `favorable_against` by uuid lookup instead of a linear find: no change.
- Reference reads instead of component copies in steering and fire control:
  steering unchanged, fire control twice as slow (codegen); reverted.

### Where it levels off, and the levers outside the step track's files

- **`World::index_of`** (world.rs, snap's file) is a uuid hash plus a binary
  search over the 664-byte entity rows: about 10.5 ns warm, and a tick makes
  about 530 lookups at bench110 and 900 at bench200, spread over every
  system. A verified per-bucket index hint (applied by the coordinator after the merge,
  derived state checked against the insertion order at every use, falls back
  to the binary search) measured, native step total without timers: bench110
  50.2 -> 44.9 µs (-10.6%), bench200 84.8 -> 75.4 µs (-11.5%); parity.sh OK on
  combat, ai_dogfight and ship_travel with it applied. Committed by the
  coordinator after the merge (all 28 scenes and the soaks pass with it).
- **Row layout** (components.rs, snap's): movement (5.5 / 9.3 µs), the hull
  posing systems, the providers, the decision scan and the collision gather
  all stream the 664-byte rows to touch a few fields; movement is about
  18 ns per entity, mostly memory. A hot/cold split (MovementState,
  MovementPhysics, hulls, a few markers in a dense array) is the next large
  step lever; the step track did not change layout.
- **find.query** (10 µs at bench110) is now about half grid lookups (243
  shots/tick, ~20 ns each, latency- and branch-bound) and half narrowphase on
  the ~22 candidates per tick that pass the box test (posing, SAT, swept
  test). Further cuts would need a different broadphase structure, which the
  measurements above do not justify.

## Parallelism (estimate only; nothing built)

Which parts of a step could run on several threads and stay bit-identical:

- **Per-entity integration** (movement; later per-projectile flight, shield/armor
  regeneration): each entity reads its own state plus time, writes only itself.
  Data-parallel with no reductions, so deterministic for free.
- **Snapshot/restore**: memcpy of disjoint ranges; parallel, but memory-bound
  and already ~0.3 µs for 200 ships.
- **Collision broad phase / pair tests**: parallel if the grid build and the
  pair list are put back into the TS order (sort by insertion order) before any
  effect is applied.
- **Serial by construction**: anything that draws from the single world RNG,
  mints ids (projectile spawns), or emits events into the FIFO queue (damage,
  death, removal) must keep the TS order: TS uses one RNG stream and one queue,
  and parity is bit-exact. Partitioning would change the draw order.
- **Whole-world parallelism**: resimulating several input hypotheses in
  separate workers (speculative rollback), or running the resim in one worker
  while the display worker draws.

At this slice's cost (≈10 µs a tick for 200 ships) a thread barrier (µs-scale in
wasm threads, which also need SharedArrayBuffer and a cross-origin-isolated
game page) would eat most of the gain; only heavier stages (collisions with many
projectiles) could make intra-tick parallelism pay.

## Load cost (`load_cost.sh`)

```bash
rust/bench/load_cost.sh                 # 05b34408 against HEAD
rust/bench/load_cost.sh <old> <new>     # any two commits; LOAD_KEEP=1 measures the last builds again
```

What `load_bundle` takes in milliseconds, native and in wasm under Node, on bundles of the
real game data, the two builds interleaved. Local only, its results too.

The first load of a process, and the median of the 25 after it, on two cores (`LOAD_CPU`,
`LOAD_LOADS`). Not of 6 on one: V8 goes on compiling the hot functions during the first
loads, and with a single pinned core it does so while a load's clock runs.

## Quick native check (`quick_native.sh`, about one minute)

```sh
rust/bench/quick_native.sh                       # builds this tree, measures, prints a table
rust/bench/quick_native.sh --compare old.tsv     # also flags any figure > 3% worse than old.tsv
QUICK_BINS="a=/dir/a b=/dir/b" rust/bench/quick_native.sh   # interleaved A/B of prebuilt builds
```

Natively, pinned (`taskset -c ${QUICK_CPUS:-8-11}`), for the ship and the ai
workload on bench10, bench50_fire, bench110 and bench200 (and dense50, dense110 and missiles110,
union workload only, and wings110 on the complete simulation), it reports **step**,
**snapshot**, **restore**, **rollback_k60** and **resim_k60** (µs, medians of
`QUICK_ROUNDS`=3 rounds of `bench_native`; build order alternates per round),
the snapshot ring (MiB, 60 snapshots + the scene, `nova_sim memprobe`) and
snapshot size. Results go to `out/quick/results.tsv`; later builds are compared
with the first `QUICK_BINS` label and with `--compare`, flagging anything more
than `QUICK_FLAG_PCT` (3) percent worse; a rollback check mismatch exits 1.
Scenes are generated with this tree's harness and cached by the hash of the
generator and harness. A build that refuses a workload (the gate refuses the
ship stage) is skipped for it. `bench_native --param cycleSnapshot` makes the
snapshot figure snapshot every ring point in turn instead of the one point the
warm-up happened to stop at (that took the snapshot spread from 72% to 3%).

**Stability** (3 runs on one commit, 2026-12-23, shared box): run 2 and 3 vs run
1, every figure within ±1.6% for step, rollback_k60 and resim_k60; snapshot and
restore (sub-17 µs figures) within ±3.1% except one +4.9% snapshot. In-run
round-to-round spread: step ≤4%, rollback/resim ≤4.6%, snapshot/restore ≤10%
(one 14.8% restore outlier). Treat a single 3–5% snapshot/restore flag as noise
and re-run; step and rollback flags above 3% are real.

### The creep since the gate (57ab93eb) and the snap pass

ai workload, µs (ship workload did not exist at the gate):

| scene | build | step | snapshot | restore | rollback_k60 | resim_k60 | ring MiB | snap KB |
|---|---|---|---|---|---|---|---|---|
| bench10 | gate | 3.64 | 0.32 | 0.47 | 219 | 195 | 6.5 | 12 |
| | 80560df5 | 3.87 | 0.45 | 0.85 | 241 | 205 | 8.1 | 15 |
| | snap | 3.83 | 0.45 | 0.66 | 240 | 205 | 8.1 | 15 |
| bench50_fire | gate | 27.8 | 1.89 | 2.69 | 1888 | 1609 | 31.7 | 65 |
| | 80560df5 | 29.0 | 2.34 | 4.40 | 2098 | 1659 | 37.1 | 77 |
| | snap | 28.7 | 2.38 | 3.47 | 2070 | 1643 | 37.1 | 77 |
| bench110 | gate | 49.4 | 3.99 | 5.44 | 3736 | 2969 | 57.1 | 135 |
| | 80560df5 | 51.1 | 5.10 | 9.23 | 3980 | 3070 | 68.9 | 160 |
| | snap | 50.0 | 5.02 | 6.98 | 3915 | 3008 | 68.9 | 160 |
| bench200 | gate | 87.6 | 6.06 | 8.71 | 6625 | 5302 | 93.7 | 196 |
| | 80560df5 | 91.7 | 7.82 | 14.8 | 6929 | 5460 | 112 | 232 |
| | snap | 89.4 | 7.85 | 11.8 | 6962 | 5406 | 112 | 232 |

Where it went: the snapshot grew 18–25% (new real state: ShipStatus with cloak,
cloak scanner, jamming, the ship-physics copy, five World entities), and encode
is memcpy-bound, so snapshot time follows the bytes. Restore grew 70–80%: the
template decode of the new groups plus blanking whole fixed arrays; the snap
pass took 20–25% back (blank only the array tail between the two lengths,
clear group slots by discriminant, no free-list allocation). Step grew 3–6%,
spread over collision, weapons, aggression and the proximity fuse (bigger
`Components`/`Entity`, more entities) plus the stat providers; fusing the
provider passes took a third to a half of it back on ai and 5–12% off the ship
stage.

### TS-applicable wins (would apply equally to the TS engine; TS not changed)

- **Fuse adjacent provider passes.** Systems that each visit every entity in
  order and touch only that entity (no insert/remove, at most one RNG drawer)
  can run as one loop with identical results: the head providers (create time,
  spawned, collision interaction, animation, outfits, ship physics, movement
  physics, shield, armor, fuel, ionization, movement state, target), the planet
  providers, Cloak + CloakScanner + CloakDrain + Iff, Ionization + Repair,
  Cargo + JumpSequence + EffectiveMovementPhysics + Gravity. In TS each pass is
  a query iteration plus component lookups, so the saving is likely larger
  there.
- **Skip a system when nothing it acts on exists.** DropCloakedTarget (no
  ship cloaked), beam reset/beam/beam damage (no beam alive), NPC respawn (no
  spawner), jump-disable cancel (no ship jumping), ship PD vulnerability (no
  hull or ship marked). The check is one scan of a small table, or in TS an
  empty query.
- Not applicable: the snapshot codec changes, by-reference reads instead of
  struct copies.

Levelled off at: snapshot encode is a memcpy of the present components
(~37 GB/s); the remaining bytes are real state (movement 23%, hurtbox 11%,
ship physics 10%, hitbox, physics, NPC). Interning ShipPhysics would save
about 10% of the bytes for a hook in npc.rs (step's file); not done. What is
left of step is in the step agent's systems (collision, weapons, NPC AI) and
per-ship math.

## The perf56 pass (branch experiment/rust-core-perf56, 2026-12-23)

Base f66a41e6 (snap and step passes merged), Opus 5.6. Output unchanged bit for
bit: 28 scenes of `parity.sh`, `collision_diff` (20000 random cases, and again
with `--polygons`), `detmath_diff`, `refusal_names`, workspace tests, and the
`--rollback` soaks (20 seeds x 1200 ticks at 20 NPCs with every option, 3 at
110 NPCs, 10 plain).

**Result, native** (`quick_native.sh`, base and tip interleaved, 5 rounds, median
µs, base → tip; worst run-to-run spread 19.6%, rollback_k60 6.5%; TSV:
`quick_baselines/d089904b_perf56_ab-vs-f66a41e6.tsv`). K=60 resim and rollback
take about half the time; a snapshot or restore into WARM memory got slower (the
smaller encoding does more work per byte), while the rollback, which walks a cold
ring, got faster from it.

| ship stage | step | snapshot | restore | resim_k60 | rollback_k60 | ring MiB |
|---|---|---|---|---|---|---|
| bench10 | 3.62 → 1.76 | 0.49 → 0.57 | 0.67 → 1.07 | 186 → 99.6 (-46%) | 226 → 146 (-35%) | 8.3 → 3.6 |
| bench50_fire | 24.4 → 11.7 | 2.51 → 3.34 | 3.60 → 6.22 | 1410 → 658 (-53%) | 1880 → 878 (-53%) | 38.5 → 10.7 |
| bench110 | 43.7 → 21.2 | 5.30 → 6.68 | 7.43 → 12.0 | 2637 → 1233 (-53%) | 3634 → 1719 (-53%) | 71.9 → 18.6 |
| bench200 | 74.6 → 36.8 | 8.37 → 10.7 | 12.7 → 19.9 | 4332 → 2173 (-50%) | 5953 → 2938 (-51%) | 118 → 29.3 |

**Result, wasm in Node** (medians of 3 interleaved runs of TS, base, tip, µs; the
three scenes ran at once on separate cores; memory = TS heap / wasm linear with
the ring full). Speedups against TS here are Node figures: Chrome's were lower
than Node's in earlier runs, so only a Chrome run (`run_all.sh`) decides the
targets.

| ship stage | TS resim_k60 / rollback_k60 | base | tip | speedup base → tip | MiB TS / base / tip |
|---|---|---|---|---|---|
| bench50_fire | 18200 / 26440 | 2219 / 2832 | 952 / 1247 | 8.2 / 9.3 → 19.1 / 21.2 | 81 / 46 / 17 |
| bench110 | 35170 / 54950 | 3965 / 5113 | 1670 / 2310 | 8.9 / 10.7 → 21.1 / 23.8 | 139 / 87 / 28 |
| bench200 | 60810 / 80350 | 6173 / 8044 | 2811 / 3689 | 9.8 / 10.0 → 21.6 / 21.8 | 217 / 136 / 40 |

**Profiles** (`nova_sim profile`, `--features systime`, one run each, so read
small rows loosely):

| ship stage, µs/tick | bench10 | bench50_fire | bench110 | bench200 |
|---|---|---|---|---|
| total (timers on) | 6.02 → 3.49 | 26.67 → 12.90 | 46.33 → 22.24 | 76.09 → 36.79 |
| collision_system | 1.55 → 0.61 | 11.62 → 4.08 | 16.19 → 4.92 | 27.19 → 8.95 |
| ↳ find.query | 0.87 → 0.15 | 7.94 → 2.19 | 10.66 → 2.26 | 17.66 → 4.29 |
| ↳ find.insert | 0.17 → 0.08 | 0.89 → 0.26 | 2.00 → 0.66 | 3.07 → 0.97 |
| ↳ handlers | 0.07 → 0.02 | 1.38 → 0.71 | 1.35 → 0.53 | 3.19 → 1.58 |
| movement and hull posing | 0.68 → 0.51 | 2.61 → 2.04 | 6.13 → 4.68 | 9.60 → 7.41 |
| npc decision + steering + fire control | 0.41 → 0.23 | 2.31 → 1.21 | 4.98 → 2.64 | 10.29 → 5.63 |
| projectile_proximity_fuse_system | 0.32 → 0.13 | 1.73 → 0.59 | 3.12 → 0.89 | 4.83 → 1.46 |
| weapons_system | 0.16 → 0.13 | 1.04 → 0.75 | 2.03 → 1.42 | 3.51 → 2.19 |
| head_providers | 0.16 → 0.15 | 0.73 → 0.66 | 1.48 → 1.38 | 2.27 → 2.09 |
| travel + disabled coasting | 0.21 → 0.09 | 0.88 → 0.39 | 1.82 → 0.87 | 2.75 → 1.33 |
| compact | 0.06 → 0.03 | 0.68 → 0.23 | 1.48 → 0.41 | 2.47 → 0.93 |
| drop_exploding_target_system | 0.04 → 0.03 | 0.31 → 0.17 | 0.80 → 0.40 | 1.36 → 0.72 |
| projectile_guidance_system | 0.11 → 0.07 | 0.45 → 0.27 | 0.76 → 0.40 | 1.20 → 0.64 |
| npc_aggression_system | 0.00 → 0.00 | 0.63 → 0.45 | 0.60 → 0.42 | 2.12 → 1.47 |
| planet_providers | 0.05 → 0.04 | 0.17 → 0.08 | 0.43 → 0.43 | 0.68 → 0.24 |

| ai stage, µs/tick | bench10 | bench50_fire | bench110 | bench200 |
|---|---|---|---|---|
| total (timers on) | 4.53 → 2.97 | 22.97 → 11.05 | 39.63 → 18.91 | 66.11 → 31.66 |
| collision_system | 1.47 → 0.65 | 11.21 → 4.00 | 15.65 → 4.90 | 26.38 → 8.71 |
| ↳ find.query | 0.85 → 0.16 | 7.71 → 2.19 | 10.42 → 2.27 | 17.26 → 4.18 |
| ↳ find.insert | 0.17 → 0.08 | 0.85 → 0.25 | 1.95 → 0.65 | 2.97 → 0.98 |
| ↳ handlers | 0.06 → 0.03 | 1.29 → 0.68 | 1.24 → 0.53 | 3.01 → 1.53 |
| movement and hull posing | 0.62 → 0.55 | 2.54 → 2.02 | 6.03 → 4.70 | 9.37 → 7.34 |
| npc decision + steering + fire control | 0.39 → 0.25 | 2.22 → 1.19 | 4.83 → 2.63 | 9.89 → 5.47 |
| projectile_proximity_fuse_system | 0.31 → 0.13 | 1.68 → 0.59 | 3.01 → 0.87 | 4.66 → 1.46 |
| weapons_system | 0.15 → 0.15 | 1.02 → 0.75 | 1.98 → 1.44 | 3.39 → 2.19 |
| head_providers | 0.09 → 0.10 | 0.41 → 0.38 | 0.78 → 0.79 | 1.19 → 1.19 |
| travel + disabled coasting | 0.03 → 0.03 | 0.10 → 0.06 | 0.14 → 0.08 | 0.22 → 0.12 |
| compact | 0.06 → 0.03 | 0.65 → 0.22 | 1.45 → 0.45 | 2.41 → 0.90 |
| drop_exploding_target_system | 0.04 → 0.04 | 0.29 → 0.16 | 0.73 → 0.39 | 1.37 → 0.71 |
| projectile_guidance_system | 0.10 → 0.08 | 0.45 → 0.27 | 0.74 → 0.40 | 1.17 → 0.64 |
| npc_aggression_system | 0.00 → 0.01 | 0.62 → 0.45 | 0.58 → 0.43 | 2.08 → 1.46 |
| planet_providers | 0.00 → 0.00 | 0.00 → 0.00 | 0.00 → 0.00 | 0.00 → 0.00 |

**Kept**, in commit order. Each figure is that change against the build before it
(native ship bench50_fire / bench110 / bench200, 3-5 interleaved rounds, %; wasm =
Node bench110). Changes under about 1% are at the edge of what this box resolves;
they were kept because several metrics agreed and the code got no worse.

| change | step | resim_k60 | rollback_k60 | wasm step / resim / rollback |
|---|---|---|---|---|
| drop pairs the shot's hit rules refuse before the narrow phase | -12.8/-9.1/-6.8 | -10.5/-7.2/-7.3 | -7.7/-4.3/-6.5 | (next row) |
| twin-delta snapshot codec (`snapshot.rs`); ring -72..-75%; warm snapshot +44..51%, restore +46..57%; bench10 rollback +11% | - | -1.3/-0.2/+5.6 (noise) | -13.2/-16.1/-9.6 | both: -15.9/-16.1/-24.3 |
| per-kind row lists; movement and hull posing in one pass | -8.7/-9.0/-8.5 | -8.9/-10.5/-11.9 | -5.5/-7.9/-6.7 | |
| a target-only proximity fuse tests its target directly | -9.9/-5.7/-6.4 | -5.8/-4.5/-1.1 | -3.1/-1.9/-3.0 | |
| compact collision keys, colliders read in place | -0.1/-3.0/-4.5 | -2.9/-3.9/-4.1 | -3.0/-2.2/-2.1 | |
| compaction moves whole runs | -2.4/-2.9/-4.2 | -2.3/-3.2/-4.2 | -2.3/-4.1/-2.3 | |
| branch-free broad phase, one cell per shot | -14.5/-15.9/-13.7 | -17.5/-16.9/-16.1 | -12.3/-13.0/-12.6 | |
| uuid table keeps a checked row hint | -2.6/-2.2/-3.2 | +0.1/-1.4/-2.1 | -2.1/-0.3/-1.5 | -4.2/-3.5/-1.7 |
| one reduction for sin and cos (marginal) | -0.6/-1.3/-0.1 | | | -1.2/-1.8/ |
| cheaper wrap and Angle modulo (marginal) | -1.0/-0.4/-2.9 | -1.5/-1.5/-0.2 | | /-0.2/ |
| tombstones gather up to 16 before a compaction | -0.4/-1.1/-2.1 | -0.3/-3.0/-1.3 | -0.1/-2.1/-1.1 | -1.5/-1.4/-2.0 |
| unchargedTurnRate memoised (marginal) | -0.8/-1.0/-0.4 | -1.6/-1.6/+0.4 | | ~0/~0/-1.3 |
| NpcDecision rejects by gövt first, copies nothing until due | -1.8/-1.8/-1.4 | -1.4/-1.8/-1.8 | -2.2/-2.5/-3.7 | -2.8/-2.2/-1.7 |
| bearing estimate (error < 0.005 rad), exact atan2 near a limit | -2.9/-2.7/-4.4 | 0/-2.4/-4.6 | -2.2/-1.9/-2.9 | -1.6/-1.3/-0.9 |
| hitbox + recharge in one pass, no whole-row copies in handlers, exploding targets by a bit test | -2.7/-2.8/-2.6 | -2.3/-2.9/-1.4 | -1.7/-1.7/-2.3 | -3.7/-1.9/-1.0 |
| per-axis bit strips replace the hash grid (`collision/strips.rs`) | -4.9/-4.4/-2.9 | -4.0/-3.1/-3.3 | -2.8/-2.6/-2.3 | -2.9/-2.6/-2.1 |
| strip numbers without saturating casts | -2.5/+0.4/-1.8 | -2.1/-1.6/-1.6 | -0.3/-1.6/-3.2 | (next row) |
| decision, steering, fire control in one pass | -0.5/-0.5/-0.5 | -0.4/-0.3/-1.0 | | both: -4.2/-2.9/-1.6 |
| ship upkeep, ionization + disable, travel + coasting each in one pass | -1.2/-0.6/-1.4 | -1.7/-1.6/-1.1 | -0.8/-0.3/-1.8 | -0.9/-1.5/-1.3 |
| shots' providers in one pass, defender scan rejects by gövt first | -2.8/-2.4/-1.0 | -2.0/-1.8/-2.9 | | -0.5/0/-0.7 |
| `Hull::radius` inlined | under 1 | under 1 | under 1 | -3.3/-3.5/-2.1 |
| entity lookup and movement inlined | under 1 | under 1 | under 1 | -3.2/-2.3/-1.9 |
| snapshot writer is a pointer cursor: snapshot -6.0/-5.9/-8.5, wasm -5.8 | - | - | -1.3/-1.2/-1.1 | //-1.9 |

**Tried and not kept** (same metrics; three figures = the three scenes):

- Collision keys pushed inside the movement pass: step +4.8/+11.7/+4.9, resim
  +8.4/+9.5/+5.8, wasm step +2.3, resim +3.0.
- Fully branch-free sin, cos and atan: step +1.3/+2.1/+1.4, wasm step +4.0, resim
  +4.1, rollback +3.3.
- Grown boxes with a single-cell query in branchy code: +2.1/-1.4. The same idea
  made branch-free is the 14-16% above.
- Hot/cold split, sampled by moving Blast (96 B) out of the row: noise. Row width
  is not what limits the step at these sizes; instruction count is (about 3.6
  instructions per cycle, about 400 branch misses per tick).
- Hash grid with 2048 buckets: no difference. Cells of 192 or 256 px: step
  +0.5..+2.1, wasm +0.9/+1.5. Strips of 128 or 40 px: within 1%.
- Wasm builds (step / resim / rollback): no bulk memory -2.0/+0.4/+0.2; simd128
  -1.4/-0.7/+1.5, again later -3.3/-1.0/+0.2 (spread 3); both +1.4/-0.5/-0.9;
  `wasm-opt -O3` +0.6/0/+2.0. None moves the K=60 figures beyond spread.

**TS-applicable** (algorithms the TS engine could adopt as well, so not a Rust
advantage; TS is unchanged):

1. Refuse a collision pair by the shot's hit rules (`projectileMayStrike`: its own
   firer, a same-govt hull, the safety time, a guided shot's non-target) before
   the narrow phase, not after it: about 92% of the pairs it reported were refused.
2. A proximity fuse that only its target can trip tests the target directly, with
   no spatial index.
3. Broad phase: grow the hitbox boxes and query one cell, or keep one bit per
   hitbox in per-axis strips and AND them.
4. Per-kind entity lists, and movement plus hull posing in one pass.
5. Snapshots that share or omit components equal to those of an entity of the
   same type.
6. The decision scan and the defender scan reject by gövt before any distance or
   flock test.
7. Decide "does the weapon bear" and "which way to turn" by a cheap bearing
   estimate, with the exact atan2 only near a limit.
8. Memoise unchargedTurnRate; collect exploding ships once and test targets
   against that set.

**A bug this pass made and caught.** Fusing DisabledMovementSystem into
`travel_block` left the old call in `step_combat2`, so disabled ships coasted
twice there. The bench digests, which only cover the ship and ai stages, did not
show it; five combat2 scenes of `parity.sh` did. Run all 28 scenes (25 s at 5 in
parallel) after every fusion, not only the bench scenes.

**Where it levels off.** The last six or so changes gave 0-3% each. No system
dominates now: at bench110 movement and hull posing 21%, collision 22%, NPC block
12%, weapons 6%, providers 6%. What is left is mostly arithmetic TS also requires
(the integrator's sin/cos and wraps, exact box and polygon tests, reload checks).
In the wasm profile snapshot encode (15%) and decode (9%) are now as large as
collision (13%). Ideas not tried: interning ShipPhysics (an index instead of the
values), restoring only rows that changed, simd128 written by hand for the
strips, and running the pose pass on threads.

## Dense scenes and the full-sim gap (branch experiment/rust-core-dense, 2026-12-23, oracle 743cb475)

**The question.** One TS K=60 rollback at 110 ships costs ~33-35 ms on `bench110`
(reduced world, Chrome), but ~150-195 ms in `packages/nova/scripts/rollback_benchmark.mjs
--data synthetic` and several times that with `--data real` (Node; its figures are kept local). Why, and does the
wasm ratio hold in a fight that heavy?

**The answer.** The gap is the fight, not missing systems. Systems not yet
ported are 5% of the synthetic run, and a small share of the real one too. A dense scene made
only of ported systems reproduces the synthetic cost (`dense110` 149-170 ms, full
simulation 149-174 ms). On it **the wasm advantage at K=60 halves: 10x instead of 20x**
for a rollback, 7.6x instead of 19x for the resimulation alone (Node, below).
Over half of the Rust step there is one system, WeaponsSystem.

### The gap, broken down (110 ships, TS in Node, one K=60 rollback)

µs per resimulated tick (x60 = one rollback), from the per-system run below:

| | bench110 | dense110 | full, synthetic | bench110 → synthetic |
|---|---|---|---|---|
| **whole rollback** | **891** | **2782** | **2554** | **+1663** |
| WeaponsSystem | 62 | 474 | 824 | +762 (46%) |
| pair finding (CollisionSystem) | 114 | 434 | 470 | +356 (21%) |
| hit handling (collision responses, proximity fuse, blasts, beam damage, knockback) | 49 | 222 | 199 | +150 (9%) |
| snapshot + restore | 305 | 505 | 507 | +202 (12%) |
| NPC AI (aggression, decision, fire control, steering) | 116 | 641 | 13 | -103 |
| systems not ported | 0 | 0 | 94 | +94 (6%) |
| inputs | 3 | 0 | 14 | +11 |
| other ported systems (movement, hulls, providers, guidance, ...) and stepping overhead | 242 | 505 | 433 | +191 (11%) |

- **Host:** Node is ~1.4x slower than Chrome on the same scene (bench110
  rollback_k60: 48.0 ms against 33.1-35.0 ms in RESULTS_PERF_2026-12-24.md, on the previous
  oracle). So 35 ms in Chrome is ~48-53 ms in Node, and that is the start of
  the table. The full simulation was not run in Chrome.
- **Entity count:** 362 → 853, and more on real data. Snapshot and restore, and the "other"
  row, follow it (0.6-1.1 µs per entity and tick for snapshot + restore).
- **Pairs:** the grid offers 200 → 3837 candidates per tick, the boxes of 23 → 138 overlap,
  11 → 56 are reported. On real data far more do, which is most of that run's extra cost.
- **Missing systems:** "ported" is read from the PROGRESS.md checklist and counts a
  ported system whole, including branches the slice still refuses (bays,
  point defense against ships, ...). So 5% is a lower bound for what is missing.
- **The full benchmark's fleet runs the old simple AI** (it fires all the
  time, in reach or not), so it pays nearly nothing for NPC AI. The dense scenes run the
  real NPC AI and do pay: NpcAggressionSystem is 17% of dense110's rollback.

### Per system

`ts_profile/`, hook described there; µs per resimulated tick and share of the systems' sum. GC pauses are
included (~14%). Counts come from a separate counting run.
The profiler adds about 2% (148.9 ms without, 152.5 ms with). The same was measured on a real fight, kept local.

| | bench110 | dense110 | full, synthetic |
|---|---|---|---|
| step | 581 | 2273 | 2030 |
| snapshot | 247 | 401 | 418 |
| restore, spread over the ticks | 57.8 | 104 | 88.7 |
| **systems ported to Rust** | 575 (100%) | 2263 (100%) | 1923 (**95.3%**) |
| **systems not ported** | 0 | 0 | 93.8 (**4.7%**) |

| Ported systems | bench110 | dense110 | synthetic110 |
| --- | --- | --- | --- |
| CollisionSystem | 114 (19.8%) | 434 (19.2%) | 470 (23.3%) |
| WeaponsSystem | 61.8 (10.8%) | 474 (20.9%) | 824 (40.8%) |
| NpcAggressionSystem | 25.2 (4.4%) | 484 (21.4%) | 1.10 (0.1%) |
| movement | 59.9 (10.4%) | 144 (6.4%) | 132 (6.6%) |
| ProjectileProximityFuseSystem | 18.8 (3.3%) | 90.2 (4.0%) | 95.2 (4.7%) |
| ProjectileCollisionSystem | 15.7 (2.7%) | 74.6 (3.3%) | 65.2 (3.2%) |
| BeamCollisionSystem | 3.48 (0.6%) | 20.6 (0.9%) | 16.4 (0.8%) |
| ProjectileGuidanceSystem | 5.12 (0.9%) | 40.5 (1.8%) | 49.9 (2.5%) |
| UpdateHurtboxHullSystem | 17.8 (3.1%) | 45.1 (2.0%) | 37.6 (1.9%) |
| NpcDecisionSystem | 42.6 (7.4%) | 78.5 (3.5%) | 4.75 (0.2%) |
| ProjectileLifespanSystem | 22.4 (3.9%) | 35.5 (1.6%) | 33.9 (1.7%) |
| UpdateHitboxHullSystem | 7.04 (1.2%) | 30.9 (1.4%) | 31.3 (1.5%) |
| BlastCollisionSystem | 1.85 (0.3%) | 11.5 (0.5%) | 8.00 (0.4%) |
| MissileJammingSystem | 1.77 (0.3%) | 9.85 (0.4%) | 6.82 (0.3%) |
| NpcFireControlSystem | 24.2 (4.2%) | 45.4 (2.0%) | 2.22 (0.1%) |
| ProjectileBlastSystem | 1.61 (0.3%) | 13.4 (0.6%) | 4.11 (0.2%) |
| NpcSteeringSystem | 23.9 (4.2%) | 33.3 (1.5%) | 5.32 (0.3%) |
| TargetRemovedSystem | 3.06 (0.5%) | 25.0 (1.1%) | 12.1 (0.6%) |
| ProjectileHurtboxProvider | 27.1 (4.7%) | 26.0 (1.1%) | 13.5 (0.7%) |
| ProjectileAnimationProvider | 4.36 (0.8%) | 13.2 (0.6%) | 10.8 (0.5%) |
| BeamSystem | 0.12 (0.0%) | 8.12 (0.4%) | 7.12 (0.4%) |
| CreateTimeProvider | 9.61 (1.7%) | 16.8 (0.7%) | 9.41 (0.5%) |
| 58 others | 84 | 109 | 83 |

| Systems not ported | bench110 | dense110 | synthetic110 |
| --- | --- | --- | --- |
| ScoopSystem |  |  | 18.6 (0.9%) |
| CollectableEscortAI |  |  | 11.4 (0.6%) |
| ShootAllWeaponsAI |  |  | 13.4 (0.7%) |
| MarkPlayerEscorts |  |  | 9.39 (0.5%) |
| AsteroidMotionSystem |  |  | 9.05 (0.4%) |
| StellarFireControlSystem |  |  | 0.16 (0.0%) |
| ChooseRandomTarget |  |  | 5.95 (0.3%) |
| DamageAttributionSystem |  |  | 3.43 (0.2%) |
| FormationSystem |  |  | 0.62 (0.0%) |
| StellarAutoClearanceSystem |  |  | 2.48 (0.1%) |
| AsteroidDamageSystem |  |  | 1.98 (0.1%) |
| ReturnToQueue |  |  | 1.21 (0.1%) |
| 54 others | 0 | 0 | 16 |

### The scenes

`gen_scenes.mjs --dense 50,110` (default on the ship stage; `--dense none` leaves them out)
writes `dense50` and `dense110`: the full benchmark's formation (rows of ten, 180 px apart, ±10 px
jitter, random headings, at rest), two hostile gövts alternating, 600 ticks. Outfits are
multiplied until the mix of shots matches the full synthetic run; a massless
shield outfit keeps everyone alive, standing in for that benchmark's mending.
One hull is swapped for its twin that point defense cannot target, because the slice refuses
that case, and the carrier has no bay.

Means per tick:

| | bench110 | dense50 | dense110 | full, synthetic 110 |
|---|---|---|---|---|
| entities | 362 | 342 | 711 | 853 |
| live shots | 258 | 282 | 585 | 573 |
| - guided | 31 | 113 | 242 | 227 |
| - point defense | 0 | 20 | 38 | 32 |
| beams | 0 | 3.3 | 7.7 | 9.9 |
| asteroids | 0 | 0 | 0 | 170 |
| grid candidates | 200 | 404 | 1034 | 3837 |
| pairs with overlapping boxes | 23 | 58 | 125 | 138 |
| pairs reported | 11 | 30 | 66 | 56 |
| TS rollback K=60, Node (ms) | 44-54 | 61-65 | 149-170 | 149-174 |

Entities differ mainly by the 170 asteroids, which probably also
account for most of the extra grid candidates (not checked). The TS ranges are over runs under different load on the shared box.
The same counts on a real fight are kept local.

The soak has the same fight with random loadouts: `ts_harness/ai_soak.mjs ... --dense`.

### Wasm against TS (Node, K=60)

`node_ratio.sh`: three rounds, engines alternating, cores 16-23. µs, medians of the rounds' means,
ratio with its range over rounds:

| scene | TS rollback | wasm rollback | **rollback ratio** | TS resim | wasm resim | **resim ratio** | memory, ring full (MiB, TS / wasm) |
|---|---|---|---|---|---|---|---|
| bench50_fire | 21816 | 1190 | 18.5x [17.6-18.5] | 15416 | 913 | 16.3x [16.1-17.5] | 78 / 17 |
| bench110 | 43632 | 2170 | 20.1x [19.4-20.2] | 29689 | 1602 | 18.7x [18.0-18.7] | 141 / 27 |
| dense50 | 61139 | 5633 | **10.7x** [10.6-11.0] | 45809 | 5129 | **8.9x** [8.6-9.1] | 125 / 27 |
| dense110 | 170225 | 16870 | **10.1x** [9.3-10.4] | 118031 | 15781 | **7.6x** [7.2-7.7] | 250 / 53 |

These are Node ratios. TS is faster in Chrome, so expect lower ones there (not measured here).

Native (`quick_native.sh`, µs, all checks ok; worst run-to-run spread 20.0%: step 20.0%, snapshot 13.1%,
restore 17.1%, rollback_k60 18.5%, resim_k60 12.4%; load 3-4 from other work):

| scene | step | snapshot | restore | rollback_k60 | resim_k60 | ring MiB |
|---|---|---|---|---|---|---|
| bench50_fire | 11.2 | 3.26 | 6.05 | 861 | 642 | 10.7 |
| bench110 | 20.3 | 6.49 | 11.7 | 1706 | 1206 | 18.6 |
| dense50 | 56.2 | 5.58 | 8.00 | 3913 | 3406 | 18.5 |
| dense110 | 183 | 12.0 | 18.2 | 11508 | 10419 | 38.6 |

### For the projection: Rust cost per system

Native, `nova_sim profile` with the `systime` feature, µs per tick over the whole scene. The TS columns
are the resimulated ticks above, so read the quotients as rough.

| system | Rust bench110 | Rust dense50 | Rust dense110 | TS dense110 | TS / Rust |
|---|---|---|---|---|---|
| **tick** | 21.4 | 54.6 | 165.7 | 2273 | 14x |
| weapons | 1.43 | 23.7 | **91.2 (53%)** | 474 | **5x** |
| collision (finding and handlers) | 4.76 | 12.9 | 32.4 | 541 | 17x |
| movement and hulls | 4.52 | 4.93 | 10.9 | 220 | 20x |
| proximity fuse | 0.86 | 2.75 | 6.29 | 90 | 14x |
| NPC aggression | 0.42 | 1.48 | 6.25 | 484 | 77x |
| NPC decision, steering, fire control | 2.55 | 1.67 | 4.71 | 157 | 33x |
| guidance | 0.39 | 1.82 | 4.19 | 41 | 10x |
| beam damage | - | 0.99 | 3.61 | 4.7 | 1.3x |

(TS collision = CollisionSystem plus the projectile, beam and blast collision
systems; movement = movement plus both hull updates.)

- **Next lever: WeaponsSystem.** It grows 3.8x from dense50 to dense110 for 2.2x the
  ships. Probable cause, from reading the code and not yet confirmed by a profile:
  `choose_point_defense_target` (`systems/point_defense.rs`) walks every entity for every
  ready point defense mount, where TS asks a cached list of prey. It is worth more in the
  full fight, where TS too spends most of its time in weapons.
- **After that, pair finding,** which dominates the fight with real hulls (measured, kept local).
- **NPC aggression flatters the dense ratio.** It is 17% of the TS rollback and
  nearly free in Rust. Taking it out of both sides leaves roughly 8.5x on
  dense110 (an estimate). Rooms full of NPCs do run it; the full benchmark's fleet does not.

### Real data: what refuses it

**Nothing, since wave 4's track R.** The unmodified fight loads and runs bit for bit like TS
(50 and 110 ships, 601 ticks, natively and in Chrome's worker). `real_probe.mjs` still
builds the fight on the local data, runs it until the engine refuses, cuts the refused feature and
tries again, so it says what a changed data set or an older stage (`REAL_SLICE=`) is missing. To time the
fight in Chrome: `real_bench.sh` ("The real fight in Chrome" below).

Before that, the refused features were cut (retreating gövts, inertialess hulls, bays, hull AI flags,
armed planets, asteroids, reinforcements, submunitions at the nearest target, jamming). The cut fight ran
bit for bit like TS, but with far fewer entities and shots, so it is **not** a stand-in for the real
fight. Its timings are kept local.

### Rerunning

```sh
bench/node_ratio.sh                                  # wasm / TS in Node, sparse and dense, ~4 min
bench/ts_profile/run_full.sh synthetic 110           # or: real 110 (needs the local Nova_Data link)
bench/ts_profile/run_scene.sh <sceneDir> <outDir> bench110 dense50 dense110
node bench/ts_profile/report.mjs <outDir> bench110 dense110 synthetic110 --top 25
node bench/real_probe.mjs <nova_sim>                 # refusals; output stays in rust/out
```

The profiler changes no TS file: `hook.mjs` patches the compiled `nova_ecs` world,
rollback plugin and (counting runs only) collisions plugin in memory, through a Node module load hook.

### The real fight in Chrome (local only)

```sh
bench/real_bench.sh                       # 50 and 110 ships, K=8 and K=60, 3 passes
REAL_FIGHTS=rwings REAL_SHIPS=110 bench/real_bench.sh   # one fight (default: rdense and rwings)
BENCH_QUICK=1 bench/real_bench.sh         # short measurements: does it run?
```

The headline protocol of `run_all.sh` (wasm in Chrome's worker against the reduced TS world in Chrome's
worker, rollback and resim, passes alternating which engine goes first) on `real_probe.mjs`'s fights with
nothing taken out: `rdense<N>`, the full benchmark's `--data real --ai`, and `rwings<N>`, the same with its
`--wings --player`. (In that one the benchmark's ship 0 is an NPC, brain, gövt and firing group included,
that also has ControlledBy. No game makes such a ship and the engine refuses it, so ship 0 is a pilot's ship
without input.) It needs `packages/nova/Nova_Data/{Nova Files,Plug-ins}` and a clean `rust/`
(or `BENCH_ALLOW_DIRTY=1`). `real_probe.mjs ... bench` writes the scene, the bundle and a seed of the
records the TS world read; it stops if the engine refuses anything.

**The normal case, `wasm`, has the tables of the whole game** (`bundle.full.json`: every shïp, wëap, oütf and
gövt), as a client has them; the second, `wasm-own`, only the records the fight itself needs (`bundle.json`).
**Figures of the real fights from before 29 December 2026 are all of the fight's own tables.** That hid a
search whose reach came from the longest fuse in the data (repaired since; `scenes/long_fuse.json`). TS asks
with each shot's own fuse, so its seed, the records its world read, is the same for both.

Both engines' Chrome traces are compared with the TS oracle's, and every rollback measurement is checked.

Everything goes to the git-ignored `rust/out/real_bench` (`results.md`, `results.json`). **Nothing derived from
real data is ever committed, the timings included.** It needs several GB of disk
while it runs. The shields are x200, so that the fight outlasts the run.

## The dense pass (branch experiment/rust-core-dense-perf, 2026-12-24, oracle 6ea1ade8)

Goal: the crowded scenes. ea78be1a → 1bdbf5de, native, 5 interleaved rounds
(`quick_baselines/1bdbf5de_dense-perf_ab-vs-ea78be1a.tsv`), µs:

| scene | step | resim_k60 | rollback_k60 | ring MiB |
|---|---|---|---|---|
| dense50 | 54.7 → 32.2 (-41%) | 3298 → 1941 (-41%) | 3807 → 2409 (-37%) | 19.0 → 19.0 |
| dense110 | 165 → 75.7 (-54%) | 9662 → 4683 (-52%) | 10674 → 5546 (-48%) | 39.5 → 39.5 |

bench10, 50_fire, 110 and 200 moved by at most 3% either way, on both stages.

Wasm in Node against the reduced TS world (5 rounds, the three alternating;
memory with the ring full):

| scene | figure | TS (µs) | wasm before | wasm after | ratio before → after |
|---|---|---|---|---|---|
| dense50 | step | 627 | 76.4 | 46.1 | 8.2× → 13.6× |
| dense50 | resim_k60 | 39514 | 4605 | 2783 | 8.6× → 14.2× |
| dense50 | rollback_k60 | 55720 | 5138 | 3307 | 10.8× → 16.9× |
| dense50 | memory (MiB) | 122 | 27.6 | 27.2 | |
| dense110 | step | 1716 | 221 | 111 | 7.7× → 15.5× |
| dense110 | resim_k60 | 105212 | 13209 | 6685 | 8.0× → 15.7× |
| dense110 | rollback_k60 | 150106 | 14425 | 7864 | 10.2× → 19.2× |
| dense110 | memory (MiB) | 243 | 54.7 | 54.3 | |

Much of that lead is algorithms TS could take as well (the list below).

Per system (`nova_sim profile`, median of 3, µs/tick, nested timers included in
their parents; a local 110-ship fight on data that is not checked in was measured too, not recorded here):

| system | dense50 | dense110 | bench110 |
|---|---|---|---|
| whole step | 54.6 → 33.8 | 159 → 77.5 | 23.6 → 23.9 |
| weapons_system | 21.3 → 4.1 | 79.0 → 9.2 | 1.5 → 1.5 |
| collision_system | 13.6 → 10.2 | 33.9 → 23.9 | 5.0 → 5.2 |
| - find.query | 8.5 → 5.1 | 20.2 → 11.9 | 2.3 → 2.3 |
| - collision.handlers | 2.1 → 1.9 | 6.4 → 5.2 | 0.6 → 0.7 |
| movement_and_hulls | 5.1 → 5.0 | 11.2 → 10.9 | 4.6 → 4.6 |
| npc_aggression_system | 1.8 → 1.7 | 7.6 → 5.8 | - |
| projectile_proximity_fuse | 2.9 → 3.0 | 6.6 → 6.7 | 0.9 → 0.9 |
| beam_damage_system | 1.2 → 1.1 | 4.3 → 3.3 | - |

`npc_aggression_system` runs inside beam_damage_system and collision.handlers:
"beam damage" was slow because each hit provoked the victim's allies, and each of
those looked through all ships for its followers.

**Kept** (step, native A/B against the build before; 2-4 rounds each):

| change | dense50 | dense110 | bench110 |
|---|---|---|---|
| leaders' followers gathered once per damage event | - | -0.5% | - |
| uuids ordered by a precomputed number; the reversed pair looked up only if both can hit; reinforcement odds summed without a sort | about -2% | -0.4% | 0 |
| point defense prey in columns kept for the step, whom it flies at first | -31% | -41% | 0 |
| beam: hit rules and own axes before shapes; raycast shares the pose cache | -0.9% | +2.3% (noise) | -0.4% |
| point defense prey chained by target and target's flock root | -7% | -12% | 0 |
| defenders, followers and side strengths gathered once per system that hits | -0.6% | -3.3% | 0 |
| point defense prey in its own blocks of the broad phase; beam axes before any entity read | -4% | -7% | +0.5% |
| beam reach per axis worked out once; raycast divides only for edges it may cross; reinforcement call looked up last | 0 | +0.5% (noise) | - |

**Rejected** (reverted):

- What a fuse asks of its candidates (firing group, gövt, rock) in columns of the
  index: dense +0.2 to +0.6%, no resim gain on the local fight.
- Skipping the defender scan when the last event had the same attacker and
  victim's gövt: no better than the build without it.
- Defenders sorted by gövt, to skip whole gövts: dense +1.0 to +1.8%.

**TS-applicable** (TS is unchanged):

1. `provokeLeaderFleet` scans every ship for each provoked defender: gather the
   followers by leader once per damage event, or once per emitting system.
2. The same for the defender scan's candidates and `considerNpcCall`'s strengths
   (sums per gövt; the uuid sort is only needed when a strength is no whole number).
3. Point defense: keep the prey for the step, and look only among those flying at
   the firer, its owner or their flock root.
4. Order collision pairs by a rank or number made once per uuid, not by comparing strings.
5. Look up the reversed pair only when both entities have a hitbox and a hurtbox.

TS has the beam axis test, the early refusal and a separate point defense grid already.

**Where it levels off.** The last kept change gave 0-4% and three of the last four
tries gave nothing. In dense110 no system is above a third of the step: collision
31%, movement and hull posing 14%, weapons 12%, proximity fuses 9%, NPC block 8%,
aggression 7%. What is left is work per entity. The next lever is the size of the
entity row (a hot/cold split was tried by perf56 without a win), or asking a
guided shot only about its target in the broad phase (estimated under 3%, not tried; the missile pass tried it: slower).

## The missile pass (branch experiment/rust-core-realperf, 2026-12-24, oracle 6ea1ade8)

Goal: a crowd in which the missiles are the load. The dense scenes have no rocks and few flak rounds and
hid two costs: every jammable missile looked at every rock (missiles x rocks), and a fuse that may
strike a rock asked an index of everything. `missiles110` (see "Scenes") shows both.
f48c64bf → 3bc50c5d.

Per system, native (`nova_sim profile`, median of 3, µs/tick, nested timers included in their parents):

| system | missiles110 | share | dense110 |
|---|---|---|---|
| whole step | 344.9 → 176.6 | | 82.3 → 81.3 |
| projectile_proximity_fuse | 106.5 → 26.5 | 31% → 15% | 6.9 → 6.2 |
| missile_jamming | 82.2 → 4.5 | 24% → 3% | - |
| collision_system | 52.0 → 48.1 | 15% → 27% | 25.2 → 24.8 |
| - collision.find | 41.1 → 37.8 | 12% → 21% | 19.6 → 19.1 |
| - collision.handlers | 10.7 → 10.1 | 3% → 6% | 5.5 → 5.5 |
| weapons_system | 26.2 → 25.3 | 8% → 14% | 9.8 → 9.9 |
| movement_and_hulls | 19.8 → 18.8 | 6% → 11% | 11.3 → 11.3 |
| npc_aggression_system | 12.8 → 12.0 | 4% → 7% | 6.3 → 6.3 |
| beam_damage_system | 9.9 → 9.2 | 3% → 5% | 3.5 → 3.6 |

Every scene, whole runs, user-mode cycles (min of 12-15 interleaved rounds). The box was too loaded for
`quick_native.sh` (spread up to 100%), so no baseline file was checked in; cycles repeat within about 1%:

| bench10 | bench50_fire | bench110 | bench200 | dense50 | dense110 | missiles110 |
|---|---|---|---|---|---|---|
| -1.8% | -0.2% | -0.9% | -1.2% | -2.5% | -1.4% | -46.5% |

The ai workload: bench10 +0.7%, the others -1.4 to -2.2%.

Wasm in Node, missiles110 (µs, median of 3 rounds, loaded box): step 648 → 360, resim_k8 5200 → 2874,
rollback_k8 5832 → 2666, resim_k60 33557 → 19875, rollback_k60 41496 → 20452. Memory with the ring full
73 → 76 MiB (TS 331 MiB). **No ratio against TS is recorded for this scene:** TS's own time in a big
crowd depends strongly on the box's load, and wasm's does not. Measure it in Chrome on
a quiet box (`run_all.sh` knows the scene).

**Kept:**

| change | file | missiles110 | dense110 |
|---|---|---|---|
| jamming finds the rocks near a missile in an index by place; the capture cone by a bearing estimate, exact at its edge | near_index.rs, projectiles.rs | with the next: -64% (native, on the scene's first version) | 0 |
| a homing shot's fuse asks its target and an index of the rocks alone | combat.rs | see above | 0 |
| any other fuse asks the collision pass's bit strips instead of an index of its own (nothing moves in between; new entities are asked one by one) | combat.rs, find.rs, strips.rs | -4.8% | +0.1% |
| narrow phase: normals made only for a pair that reaches the polygon test; convex pairs tested by each one's own edges with a margin, the exact test only when close; projections over whole slices | hull.rs, narrow.rs, swept.rs | -1.0% | -0.6% |

**Rejected** (reverted): homing shots skipping the other ships in the broad phase (a separate block of ships:
collision.find +6%); placing each vertex once in the beam raycast (within ±1%).

**Two bugs found by the scene:**

- Rust: `handle_turning_toward` took the side to turn to from the bearing *estimate* when almost on
  target if the turn rate was negative (outfits can take more off it than a ship has). Fixed, with a unit test that
  compares it with the exact rule. It came in with the bearing estimate (cce22145); no scene or soak had such a ship.
- Bench: the TS engine ignored a scene's `patches` (its records come from a seed shared by all scenes), so
  it ran another fight than Rust. `ts_engine.mjs` now merges them; its trace equals Rust's.

**TS-applicable** (TS is unchanged): jamming could look its rocks up by place rather than scan them per
missile, and fuses could ask the collision pass's broad phase instead of building a second one.

**Where it levels off.** No change to the narrow phase gave more than a few percent, and the last try gave nothing. What
is left in missiles110 is spread: collision 27% (half of it `find.query`),
fuses 15%, weapons 14%, movement 11%, and no single line of code above about 1%. The next lever is fewer
candidate pairs or smaller entity rows, not faster tests.

## The full-simulation pass (branch experiment/rust-core-fullperf, 2026-12-24, oracle 636ebbb2)

Goal: the complete simulation (`missions`, 169 systems). The hot paths were those of the dense and missile
passes, except in wings with a player about (`wings110`), where the damage handlers did needless work.
70a658bf → e06ac294, 5 interleaved rounds (`quick_baselines/e06ac294_fullperf_ab-vs-70a658bf.tsv`), µs:

| scene (stage) | step | resim_k60 | rollback_k60 | ring MiB |
|---|---|---|---|---|
| wings110 (missions) | 127 → 105 (-17.7%) | 7627 → 6359 (-16.6%) | 9124 → 8078 (-11.5%) | 49.9 → 50.8 |
| missiles110 (escorts) | 171 → 167 (-2.5%) | 10400 → 10103 (-2.9%) | 12089 → 11933 (-1.3%) | 53.3 → 54.0 |
| dense110 (escorts) | 77.8 → 76.2 (-2.0%) | 4791 → 4703 (-1.8%) | 5937 → 5949 (+0.2%) | 40.0 → 41.0 |
| dense50 (escorts) | 32.9 → 32.0 (-2.8%) | 2011 → 1955 (-2.7%) | 2515 → 2429 (-3.4%) | 19.7 → 21.0 |
| bench110 (escorts) | 23.1 → 22.6 (-2.2%) | 1367 → 1344 (-1.7%) | 1881 → 1866 (-0.8%) | 19.7 → 21.0 |
| bench200 (escorts) | 40.4 → 40.6 (+0.6%) | 2389 → 2415 (+1.1%) | 3251 → 3211 (-1.2%) | 30.2 → 31.5 |

bench10, bench50_fire and the ai workload: resim and step within 2% either way (load 2 to 6; spread up to 29% on step).

The snapshot ring (360 slots) grew by about 1.3 MiB in every scene (0.7 to 1.3), up to +30% in the smallest. Ship rows went from 1496 to 3224 bytes when the inline tables were sized
for the largest data (`sim::limits`), and every snapshot ends with room for one entity. Time cost of that
change alone (ac98132c → a673434a, 5 rounds, five synthetic scenes): resim -0.2 to +1.5%, inside the noise.

**Kept** (resim_k60, paired rounds; native):

| change | wings110 | missiles110 | dense110 |
|---|---|---|---|
| a leader's followers found by range, not by a walk over all followers per provoked defender; side strengths stay summed with a player's side about; one lookup per step of a flock walk; an NPC already provoked is not copied | -15.5% | 0 (+1.6%, spread 23) | 0 |
| a fuse tests distances by the collision pass's keys, and reads the rest of its shot once something is in reach | -1.7% (medians of 5) | -2.7% | -2.7% |
| a hit's responsible ship worked out once for its two askers; the "let go" state of a defender read only if any NPC has one | -1.8% (medians of 5) | -0.1% | -0.5% |

The last is small everywhere; it stays because its median was negative on every scene, native and wasm.

**Rejected** (reverted):

- One sweep for the targets of several deleted entities: slower (few come in a row).
- A beam's broad-phase box cut down to its polygon's: no gain natively on missiles110 or dense110, and slower in wasm.
- The beam raycast skipping polygons wholly to one side of the beam: within noise in wasm.
- Dropping tombstones at 32 or 48 instead of 16: resim -1.9 to +1.4% on the synthetic scenes, inside the noise.
- Profile-guided optimisation of the wasm build: no gain beyond the spread.

**TS-applicable** (TS is unchanged): followers by leader and strengths kept with a player's side about (as in the
dense pass's list), and one `responsibleShip` per DamagedEvent.

**Where it levels off.** The last five tries gave nothing measurable. Outside the wings path no avoidable cost
of any size was found: what is left is the pair tests, hull posing, movement
and the per-hit handlers, plus encoding the snapshots in wasm. The next lever is structural: smaller entity rows
(tried twice without a win) or threads.

## The Neon pass (branch experiment/rust-core-neon, 2026-12-25, oracle 636ebbb2)

Goal: lower wasm K=60 rollback and K=60 resim without regressing K=8, synthetic scenes or wasm memory, starting
from `bde654ee` (after Opus 5.6's four passes had levelled off). Every kept change preserves bit-exact parity across
all 146 scenes (native and wasm), `collision_diff` (plain and `--polygons`), `detmath_diff`, `refusal_names`,
`cargo test --workspace`, and the full-option soak suites.

### End-to-end native A/B (`bde654ee` → `99b6dffe`)

5 interleaved rounds, pinned (`QUICK_CPUS=8-11`, load 0.98 1.50 2.60; `quick_baselines/99b6dffe_neon_ab-vs-bde654ee.tsv`),
µs (medians of 5, worst spread across all 12 scenes: step 2.8%, snapshot 4.6%, restore 12.4%, rollback_k60 5.0%,
resim_k60 3.0%; on `wings110`/`missiles110`/`dense110` step spread 0.5–0.9%, resim_k60 spread 0.7–2.5%):

| scene (stage) | step | snapshot | restore | rollback_k60 | resim_k60 | ring MiB |
|---|---|---|---|---|---|---|
| wings110 (missions) | 107 → 78.9 (-26.4%) | 18.0 → 14.8 (-17.7%) | 27.0 → 23.0 (-14.6%) | 8233 → 6186 (-24.9%) | 6531 → 4837 (-25.9%) | 50.8 → 47.2 (-7.1%) |
| missiles110 (escorts) | 171 → 119 (-30.3%) | 19.4 → 16.2 (-16.4%) | 24.9 → 19.4 (-22.0%) | 12003 → 8618 (-28.2%) | 10354 → 7269 (-29.8%) | 54.0 → 50.0 (-7.4%) |
| dense110 (escorts) | 78.2 → 60.9 (-22.1%) | 14.2 → 12.2 (-13.7%) | 19.6 → 16.1 (-17.8%) | 5933 → 4821 (-18.7%) | 4803 → 3648 (-24.0%) | 41.0 → 38.7 (-5.6%) |
| dense50 (escorts) | 32.9 → 26.7 (-18.7%) | 6.50 → 5.49 (-15.5%) | 8.72 → 7.11 (-18.5%) | 2520 → 2046 (-18.8%) | 2007 → 1612 (-19.6%) | 21.0 → 18.4 (-12.4%) |
| bench10 (escorts) | 2.07 → 1.91 (-7.3%) | 0.65 → 0.59 (-9.6%) | 1.17 → 1.01 (-13.7%) | 169 → 161 (-4.8%) | 118 → 112 (-5.0%) | 5.70 → 3.00 (-47.4%) |
| bench50_fire (escorts) | 13.2 → 11.4 (-13.6%) | 3.80 → 3.40 (-10.4%) | 6.57 → 5.29 (-19.5%) | 976 → 870 (-10.8%) | 730 → 647 (-11.3%) | 13.1 → 10.5 (-19.8%) |
| bench110 (escorts) | 23.5 → 21.8 (-7.5%) | 7.62 → 6.87 (-9.9%) | 12.9 → 11.1 (-14.2%) | 1924 → 1733 (-9.9%) | 1400 → 1267 (-9.5%) | 21.0 → 18.6 (-11.4%) |
| bench200 (escorts) | 41.1 → 37.3 (-9.2%) | 11.9 → 10.8 (-9.4%) | 21.2 → 18.1 (-14.5%) | 3292 → 2972 (-9.7%) | 2454 → 2178 (-11.2%) | 31.5 → 29.4 (-6.7%) |
| bench10 (ai) | 1.59 → 1.54 (-2.9%) | 0.62 → 0.55 (-10.9%) | 1.12 → 0.94 (-16.4%) | 140 → 135 (-3.2%) | 89.8 → 88.8 (-1.1%) | 5.60 → 2.90 (-48.2%) |
| bench50_fire (ai) | 11.8 → 10.5 (-10.7%) | 3.60 → 3.22 (-10.8%) | 6.45 → 5.08 (-21.3%) | 855 → 770 (-10.0%) | 617 → 553 (-10.4%) | 12.6 → 9.90 (-21.4%) |
| bench110 (ai) | 19.3 → 18.5 (-4.4%) | 7.18 → 6.32 (-12.0%) | 12.1 → 10.1 (-17.0%) | 1615 → 1482 (-8.2%) | 1137 → 1060 (-6.8%) | 20.1 → 17.6 (-12.4%) |
| bench200 (ai) | 34.3 → 31.5 (-8.4%) | 11.3 → 10.0 (-11.5%) | 19.8 → 16.8 (-15.0%) | 2841 → 2533 (-10.8%) | 2017 → 1843 (-8.6%) | 30.1 → 27.9 (-7.3%) |

Every metric across all 12 scenes improved (0 regressions).

### End-to-end synthetic wasm A/B (`bde654ee` → `99b6dffe`, Node)

Because four kept commits target wasm32 `simd128` specifically (128-bit `Strips`, `NearIndex`, SIMD `boxes_overlap`/
`boxes_apart`, SIMD narrowphase/swept projections, and `f64x2` `detmath` min/max), wasm gains more than native.
3 interleaved rounds in Node (`bench_node.mjs`, `taskset -c 8-11`, `cycleSnapshot:true`, load 0.24 → 1.27; step/resim/rollback
spread 0.2–1.3%), µs:

| scene (stage) | step | snapshot | restore_k8 | resim_k8 | rollback_k8 | resim_k60 | rollback_k60 | wasm MiB |
|---|---|---|---|---|---|---|---|---|
| wings110 (missions) | 151.0 → 104.1 (-31.0%) | 25.1 → 22.1 (-11.9%) | 42.8 → 34.4 (-19.6%) | 1317 → 904 (-31.4%) | 1575 → 1132 (-28.1%) | 9130 → 6303 (-31.0%) | 10821 → 7925 (-26.8%) | 84.8 → 77.9 |
| missiles110 (escorts) | 226.8 → 148.4 (-34.6%) | 22.6 → 22.7 (+0.2%) | 33.4 → 23.7 (-29.3%) | 1771 → 1160 (-34.5%) | 2014 → 1381 (-31.4%) | 13683 → 8967 (-34.5%) | 15430 → 10652 (-31.0%) | 84.4 → 77.7 |
| dense110 (escorts) | 110.5 → 77.1 (-30.2%) | 20.3 → 18.6 (-8.2%) | 29.1 → 22.9 (-21.2%) | 923 → 639 (-30.7%) | 1096 → 815 (-25.6%) | 6737 → 4729 (-29.8%) | 7968 → 5966 (-25.1%) | 68.8 → 62.5 |

### Native per-system profile (`43262756`, `--features systime`, µs/tick)

Compared with `bde654ee` (`missiles110` 168 µs, `dense110` 77.7 µs, `wings110` ~107 µs):

| system (µs/tick) | missions/wings110 | escorts/missiles110 | escorts/dense110 |
|---|---|---|---|
| whole step | 80.58 | 121.93 (was 168) | 61.61 (was 77.7) |
| collision_system | 25.40 | 31.90 (was 46.6) | 18.54 (was 24.2) |
| ↳ collision.find | 18.50 | 26.32 | 15.52 |
| ↳↳ find.query | 10.80 | 14.87 | 8.80 |
| ↳ collision.handlers | 6.65 | 5.39 | 2.90 |
| movement_and_hulls | 10.34 | 17.54 | 11.03 |
| weapons_system | 7.94 | 14.82 | 6.89 |
| npc_passes / npc_block | 7.74 | 9.13 | 5.75 |
| projectile_proximity_fuse | 4.26 | 13.94 (was 22.0) | 2.21 (was 4.3) |
| projectile_guidance | 2.96 | 6.41 | 3.46 |
| npc_aggression_system (nested) | 4.48 | 2.20 (was 12.1) | 1.50 (was 6.6) |
| beam_damage_system | 1.86 | 2.45 (was 9.5) | 0.73 (was 3.7) |
| missile_jamming_system | <1.0 | 4.51 | 0.56 |

### Kept (16 commits, each measured interleaved vs previous kept commit)

Synthetic `quick_native.sh` deltas are medians of 3 interleaved rounds against the preceding kept commit
(spread ≤ 10.2% across all kept runs unless noted; 0 synthetic regressions >3%).

| # | commit | change | synthetic native impact (wings110 / missiles110 / dense110) |
|---|---|---|---|
| 1 | `6b31b0a1` | Tight rotated beam AABB (exact rotated rectangle bounds from `sin_cos`), direct oriented-box broadphase rejection in `test_pair`, and lazy `pose_beam_sc` reusing `(sin, cos)` | wings110 resim -1.5% / rb -0.8%; missiles110 resim -4.6% / rb -3.8%; dense110 resim -1.0% / rb +1.2% |
| 2 | `9f8d960f` | Precomputed `Data::govt_allied` & `Data::govt_disp` matrices; shared `HitFacts` across `collision_system`, `projectile_proximity_fuse_system`, and `beam_damage_system` coalescing uniform `allied_defenders` provokes by `(govt, is_ai4)` bucket and flushing before `drain_events` | wings110 step -6.1% / resim -6.6% / rb -5.5%; missiles110 step -5.9% / resim -5.9% / rb -5.3%; dense110 step -5.9% / resim -5.8%; ai/bench200 rb -4.8% (spread ≤ 8.5%) |
| 3 | `8e972e86` | Zero-`sqrt` unnormalized `reaches_in_raw` in `collision/narrow.rs` (deferring `PoseBuf::need_normals` to cold SAT fallback), `boxes_apart` guard on outward-wound poly-circle tests, `POSE_CACHE_MAX_VERTICES` 16384 → 32768 | wings110 step -1.3% / resim -1.6% / rb -1.8%; missiles110 step -1.5% / resim -0.6% / rb -1.0%; dense110 step -0.8% / resim -2.8% / rb -1.1% (spread ≤ 6.2%) |
| 4 | `e3ce944e` | Dedicated `KindIndex::beams` + `live_beams` (O(1) beam cap check, skips full entity scan in beam systems); early distance + segment/ray AABB pruning in `beam_collision_system_at` and `beam_hull_hit_fraction`; kind-dispatched `now_collision` and pre-resolved entity indices in `now_damaged_at` / `projectile_may_strike` | wings110 step -2.1% / resim -2.3% / rb -1.4%; missiles110 step -5.2% / resim -6.2% / rb -4.5%; dense110 step -2.8% / resim -2.3% / rb -6.2%; dense50 rb -5.1% (spread ≤ 10.2%) |
| 5 | `577b0152` | Compact snapshot codec & fused decode/reindex: `#[inline(never)]` on `Group::get`/`put` (curing 43.7 KB decode bloat), snapshot `PAD` ~9.2 KB → 1280 B, packed `ProjectileExtra`/`BeamState` + `B_HURTBOX_BEAM_DERIVED` + `M_ZERO_VEL`, fast in-place `Kind::Projectile` overwrite, fused `UuidIndex`/`KindIndex` rebuild inside `snapshot::decode` | wings110 snap -2.7% / restore -7.3% / rb -1.8% / ring -4.1%; missiles110 restore -18.5% / ring -6.3%; dense110 snap -6.2% / restore -12.3% / ring -5.4%; ai/bench10..200 restore -17%..-21%, ring -7%..-48% |
| 6 | `f371793b` | Single-word `Uuid(NonZeroU64)` (top 2-bit tag, 1-instruction `Uuid::key()`); move 104 B `Blast` from `Components` into `ProjectileExtra::blast`; pack all 10 group handles from `Option<u32>` (8 B) to `Option<Slot>` (`NonZeroU32`, 4 B); `Entity` 728 B → 600 B (-17.6%) | wings110 step -8.0% / snap -7.6% / restore -14.4% / rb -7.1% / resim -8.2%; missiles110 step -5.4% / snap -8.1% / restore -21.6% / rb -5.7%; dense110 step -5.2% / restore -17.1% / resim -7.9% |
| 7 | `25a866d1` | Single-`sqrt` `shorten_to_length`/`inertialess_rest`/`approach_vec`; 128-slot gen-stamped proximity target cache + incremental `new_candidates` + hoisted `BUFFERS` + `Strips::query_one`; batched `Event::Delete` target clears; `cloak::any_cloaked` + 128-slot `GuidanceCache`; hoisted `any_returning`/`any_debris` in `collision_system` | wings110 step -0.5% / rb -1.2% / resim -0.4%; missiles110 step -3.1% / rb -1.8% / resim -2.4%; dense110 step -0.8% / resim -1.2% |
| 8 | `0dc7a427` | Exact `cross_bucket_followers` in `HitFacts`; single source lookup in `npc_aggression_at`; reusable TLS `DECIDE_SCRATCH` & lazy `attack_vector`; borrow `NpcExtra`/`ShipPhysics` in `ai2`; precomputed `Data::weapon_ammo_outfits`; lazy `get_quadrant` & hoisted `sin_cos` + TLS `fire_subs` scratch; PD/escort/formation/travel fast paths | wings110 step -2.8% / rb -1.7% / resim -2.3%; missiles110 step -3.2% / rb -6.2% / resim -5.1%; dense110 step -1.4% / resim -1.8%; dense50 step -1.4% / resim -1.6% (spread ≤ 4.4%) |
| 9 | `df2149b9` | Enable strict IEEE-754 wasm32 `simd128` in `rust/.cargo/config.toml`; hand-written 128-bit `Block128` `Strips`; `f64x2` `boxes_overlap` & `boxes_apart`; wasm32 single-instruction `detmath::js_min`/`js_max` (`f64x2_min`/`max`), `x.abs()`, `#[inline(always)] to_int32` + cold slow path, `ab < INFINITY` range check | native flat (-0.8%..+0.7%, 0 regressions); large wasm-only step/resim/rollback win (contributing to the -30%..-34% synthetic wasm total above) |
| 10 | `7e958d5b` | Hand-written wasm32 `simd128` kernels for `NearIndex` (`Block128`), `PoseBuf::push_poly` (fused `f64x2` rotation + `f64x2_pmin`/`pmax` AABB into pre-reserved spare capacity), `reaches_in_raw` (2-vertex dot products), and `swept` `world_vertices` + `project` | native unchanged (wasm32 `#[cfg]` only); consistent wasm step/resim/rollback win across all crowd sizes |
| 11 | `85f2c481` | Zero-indirection niche packing of inline components: `TypeSet(NonZeroU64)` (16 → 8 B), `AnimFrames` (`NonZeroU8` flags, 16 → 14 B), merged `Hull` (72 → 48 B), packed `MovementState` (112 → 88 B), packed `Disabled` (24 → 16 B), direct packed snapshot codec; `Entity` 600 B → 512 B | wings110 step -1.5% / snap -7.2% / restore -5.6% / rb -3.0% / resim -2.0% / ring -3.3%; missiles110 snap -12.1% / restore -5.3% / rb -2.0% / ring -1.8%; dense110 step -2.2% / snap -6.0% / restore -7.2% / rb -2.8% (spread ≤ 3.4%) |
| 12 | `bea6d424` | Replace wasm32 `f64x2_max`/`js_max` with single-instruction `f64x2_pmax`/`f64x2_pmin` (`maxpd`/`minpd`) matching exact scalar `if d > acc` semantics in `collision/narrow.rs::reaches_in_raw` and `collision/swept.rs::project` | native unchanged (wasm32 `#[cfg]` only); major wasm narrowphase/swept speedup |
| 13 | `7d47d1d4` | Key 1024-slot `PoseBuf` cache on `(template, packed_frame_range, rot_angle.to_bits())` before `frame_and_angle` (skipping `f64` divisions, `js_round`, `js_rem` on cache hits); hoist `ShiftedBox` outside inner shape loops in `narrow.rs`/`swept.rs`; SoA `SweptBuf` (`ax`/`ay`/`bx`/`by` with odd padding for shuffle-free SIMD `project_soa`); avoid cloning `HurtKey` in `test_overlaps` | native flat (-0.4%..+0.8%, 0 regressions); strong wasm step/resim/rollback speedup from shuffle-free SIMD swept projections and pre-`frame_and_angle` pose hits |
| 14 | `71ab272d` | `beam_hull_hit_fraction_bounded` (edge pre-division pruning with `best_t_bound` + underflow guard); derived `KindIndex::has_immune_to_player` O(1) guard for `passes_through`; `flock_root_of` & single-walk `flock_root_and_player_of` + 128-slot `Prey::root_cache`; keep `ProxRocks::targets` valid across detonations; zero-alloc online `best_d2` scans & reusable `WELLS` buffer | wings110 step -1.7% / rb -1.8% / resim -1.6%; missiles110 step -1.3% / rb -1.8% / resim -1.4%; dense50 step -1.0% / rb -1.5% / resim -1.3%; dense110 step -0.6% / resim -1.0% (step spread 0.8%) |
| 15 | `26c5c67a` | Flat `HullData::radii` for L1D radius lookups; contiguous `bx: [f64; 4]` in `HitKey`/`HurtKey` with hoisted `v128_load`; split `hits`/`pd_hits` and precomputed `hit_spans`/`hurt_spans` (no `slots` indirection); unrolled 1–2 strip writes; derived `KindIndex::prox_shots` (`B_PROX_FUSE` spare bit, 0 extra bytes); unified solid+PD `hits_near` + 256-slot `ProxRocks::targets` | wings110 step -4.4% / rb -3.2% / resim -4.6%; missiles110 step -3.9% / rb -5.8% / resim -5.4%; dense50 step -4.0% / resim -4.4%; dense110 step -2.9% / resim -4.4% |
| 16 | `43262756` | Carry `(init_at, recv_at)` in `ChosenPair` + `run_indexed_pairs` (zero `emit_pairs` expansion, O(1) `resolve_live`, skip no-op `Kind::Ship` emits); reorder `shot_never_strikes` before weapon table load; cache beam endpoint across consecutive hits; signed ray-line vertex side pruning + dynamic `min_t` AABB clipping in `beam_hull_hit_fraction_bounded` | wings110 step -0.1% / rb -0.1% / resim +0.2%; missiles110 step -2.0% / rb -1.6% / resim -1.2%; dense110 step -0.4% / rb -0.7% / resim -0.2%; dense50 step -0.2% / resim -0.3% (and consistent wasm win) |

**Soak bug caught and fixed (`99b6dffe`):** Full-option `ai_soak.mjs` caught an interaction between coalesced
allied-defender provokes (`9f8d960f`) and detonating projectiles that fire homing submunitions inside the same hit
batch: `npc::flush_guided_locks` ran before `HitFacts::flush_pending`, reversing the write order of `aggressor`,
`aggressor_since`, and `next_decision`. Fixed in `99b6dffe` by flushing pending `HitFacts` before applying queued
guided-submunition locks (with a zero-cost empty-queue fast return) and extending `coalesced_aggression_matches_immediate`
to fuzz interleaved guided locks.

### Rejected (11 attempts, all reverted cleanly)

1. **3-range broadphase blocks + per-entity `hit_of_ent` direct-target lookup + per-block govt masks** (after `6b31b0a1`):
   regressed synthetic native across the board (`wings110` step +2.1% / resim +1.5%, `dense110` step +1.1% / rb +2.1%,
   `missiles110` resim +1.0%, `ai/bench10..200` step +4.8%..+6.5%, resim +4.0%..+7.2%; 15 flags >3%, spread ≤ 9.5%)
   and was flat/slower in wasm. Maintaining per-entity tables and calling `w.index_of(target)` per guided shot cost
   more than querying a 2–3 block bit-strip.
2. **Split `SlotBox`/`HurtBox`, swept circle check before `colliders.skip`, mask check inside `boxes_overlap`, and `shorten_to_length` fast-skip** (2 variants, after `f371793b`):
   regressed wasm. Running swept `f64` division before `skip()` wasted divisions on pairs of friends and non-targets;
   splitting box arrays added per-push writes; reading `e.mask` in `boxes_overlap` touched `HitKey`'s second cache line
   on every strip-hit box miss; `shorten_to_length`'s extra branch mispredicted on cruising entities.
3. **Oversized `Posed` (union AABB + flags, 24 → 64 B), 2048-slot `PoseBuf` cache (128 KB), `hurt_posed` array, and scalar `Vec::push` in `push_poly`** (2 variants, after `f371793b`):
   regressed wasm on every variant. Variant A blew L1D (+200 KB working set and ~90 KB/tick memset); Variant B
   (without the bloated structs) still regressed because replacing `TrustedLen` `extend` with per-vertex `push`,
   returning `Option<(usize, usize)>` sret, and extra swept box checks degraded wasm32 codegen.
4. **Eager 40-byte `HurtFilter` in `test_overlaps`, `simd128` `wrap_pair`/`wrap_nearest_delta_pair`, and `World::insert_fresh`** (after `7e958d5b`):
   mixed/regressed in wasm. Scalar `wrap`/`wrap_nearest_delta` branches are almost always predicted-not-taken (~2 cycles),
   whereas `f64x2` pack/unpack + eager `v128` arithmetic added latency and code bloat; eager `HurtFilter` loaded all shot
   fields upfront even on single-overlap hurtboxes where `shot_never_strikes` exits earlier.
5. **Move `Shield` + `Armor` (80 B) into `SlotTable<Health>`** (shrinking `Entity` 512 → 432 B, after `85f2c481`):
   regressed synthetic native snapshot and ring (`wings110` snapshot +4.0% / rb +1.0% / ring +0.8%, `dense50` snapshot +4.8% / rb +2.4%,
   `dense110` snapshot +3.4% / rb +2.0%, `missiles110` snapshot +5.1% / ring +1.8%, spread ≤ 5.1%) and regressed wasm restore.
   Ships and PD-vulnerable missiles make up most live entities, so the indirect `SlotTable` lookups, `restore_shape`, and slot
   alloc/free on missile churn outweighed the smaller `Entity` stride.
6. **Zero-indirection shared-`flags: u8` packing of 8 optional `Components` + multi-field `Uuid`** (2 variants: 448 B and 456 B `Entity`, after `bea6d424`):
   regressed wasm restore and step. Splitting `Uuid(NonZeroU64)` into a multi-field struct broke single-`i64` register
   passing in wasm; even with `Uuid(NonZeroU64)` restored, sharing one `flags: u8` bitmask across 8 components added
   masking overhead and broke store-to-load forwarding in `snapshot::decode`.
7. **`simd128` parallel Horner polynomials in `detmath::sin_cos`/`atan`, zero-flag `pow12` memo, and `vel_sq < ts_sq` sqrt-skip** (after `bea6d424`):
   flat/slight regression in wasm. On superscalar x86-64, the two scalar Horner chains already issue in parallel across
   dual FP units without `v128.const` pool loads or lane shuffles, and cruising inertialess entities sit at `vel_sq == ts_sq`.
8. **2048-entry bit-exact fixpoint cache in `movement::inertialess_rest`** (keyed by all 5 `f64` bit patterns, after `bea6d424`):
   noise/mixed in wasm. Guided missiles and dogfighting ships change heading almost every tick, so the 80 KB cache mostly missed.
9. **SoA `PoseBuf` (`calc_x`/`calc_y`) + SoA `PolyTemplate`** (after `71ab272d`):
   regressed wasm `resim_k60` across most crowds. Splitting tiny 3–6 vertex polygons across two separate 256 KB vertex
   buffers doubled cache-line misses per cached polygon lookup, outweighing the saved `i64x2_shuffle` instructions.
10. **Snapshot codec micro-layouts (`#[repr(C)]` 40-byte `MovKinematics` raw copy, `#[inline(never)] put_projectile`, SIMD `ShipPhysics::same`, compact `FleetState`)** (4 variants, after `26c5c67a`):
    raw 40-byte copies emitted slow wasm `memory.copy`, `#[inline(never)]` spilled `Wr` onto the shadow stack, and even
    isolated `FleetState` trimming shifted `snapshot::encode` alignment and regressed native `quick_native` snapshot by
    +11–12% (and failed to improve wasm `rollback_k60`).
11. **Solid broadphase ship/other split, per-gövt `[u64; 4]` ship masks, `!prox_hit_all` target-only missile bypass, and `prox_safety` skipping** (7 variants `21A–21G`, after `43262756`):
    - Variants `21A–21D` (`ship_hits`/`other_hits`/`pd_hits` + `solid_by_uuid` + specialized `push_shot`) cut dense `find.query`,
      but bloated `collision_system` from ~22 KB to 20–33 KB and regressed synthetic native across sparse and mid scenes
      (`ai/bench10..200` +1.8%..+6.9% WORSE, `wings110` +2.6%..+3.3% WORSE).
    - Variant `21E` (isolated `govt_ship_masks` alone) still regressed native synthetic +1.0%..+2.9% across all 12 scenes
      (e.g. `ai/bench110` +2.9%, `wings110` +1.3%, `dense110` +1.6%) with too little wasm gain.
    - Variant `21F` (untouched push loop + lazy post-push `find_overlaps_filtered`) re-read `w.entities` and `data.weapons`
      and copied `strip_hurts`, regressing native synthetic +1.9%..+6.9% (21 flags >3%, `wings110` +4.3%, `ai/bench200` +6.2%)
      and wasm.
    - Variant `21G` (`HitRoute`/`HurtRoute` + generation-stamped 512-slot `solid_table` + `#[inline(never)] find_overlaps`)
      yielded near-flat wasm results within noise.

### TS-applicable findings (TS is unchanged)

1. **Tight rotated beam AABB + direct oriented-box rejection + lazy beam posing** (`6b31b0a1`): computing exact rotated
   beam bounds from `(sin, cos)` and testing receivers against the beam's local `(u, along)` box before posing the beam
   polygon avoids most beam broadphase false positives and polygon allocations.
2. **Precomputed gövt disposition/alliance tables + coalesced per-bucket `allied_defenders` provokes** (`9f8d960f`, `0dc7a427`):
   `govt_allied`/`govt_disp` are static data, and grouping uniform allied-defender provokes by `(govt, is_ai4)` across
   collision/fuse/beam hits within a tick avoids repeating O(ships) defender scans per projectile impact (`npc_aggression`
   dropped 12.1 → 2.2 µs on `missiles110` and 6.6 → 1.5 µs on `dense110`).
3. **Dedicated beam and prox-fuse entity lists + ray-side beam hit-fraction pruning** (`e3ce944e`, `71ab272d`, `43262756`):
   indexing live beams and prox-fused shots separately avoids scanning all projectiles/entities every tick; checking vertex
   signed side against the beam ray and clipping polygon AABBs against `min(min_t, best_t_bound)` skips non-intersecting
   edges before division (`beam_damage` dropped 9.5 → 2.45 µs on `missiles110` and 3.7 → 0.73 µs on `dense110`).
4. **Zero-`sqrt` narrowphase polygon checks & pre-`frame_and_angle` pose keying** (`8e972e86`, `7d47d1d4`): unnormalized
   separating-axis checks defer unit-normal `sqrt`s to close overlaps, and keying the hull pose cache on `(template, range, angle)`
   skips frame/angle math on cache hits.
5. **O(1) `has_immune_to_player` flag, precomputed weapon ammo outfit lists, single-`sqrt` vector clamping, and online `best_d2` scans**
   (`25a866d1`, `0dc7a427`, `71ab272d`): eliminate repeated linear scans, temporary arrays, and redundant `sqrt` calls across
   AI, escort, weapons, and movement systems.

### Where it levels off

After 16 kept changes (-25% to -30% native rollback/resim on dense crowds, -26% to -34% synthetic wasm, -5.6% to -48%
ring memory), the remaining cost is well balanced across subsystems (`wings110`: collision 31%, movement 13%, weapons 10%,
NPC 9%, fuses 5%; `missiles110`: collision 26%, movement 14%, weapons 12%, fuses 11%, NPC 8%, guidance 5%, jamming 4%)
with no single hot spot left to collapse without trading off sparse scenes or changing semantics. The last major
architectural attempts — further shrinking `Entity` below 512 B (via `SlotTable` indirection or shared bitmasks),
further tuning `snapshot::encode`, SoA `PoseBuf`, and solid broadphase filtering (7 variants) — all hit diminishing
returns where per-entity/per-shot bookkeeping or cache-line splits offset the pruned work on smaller or mixed crowds.
Further large gains would require either threads (disallowed) or a broadphase/storage rewrite tailored exclusively to
one workload class at the expense of the others.

## Bridge: what the display reads per frame (branch experiment/rust-core-bridge, 2026-12-24, oracle 6ea1ade8)

First a measurement prototype, for the question: if the simulation ran in wasm,
what would it cost per presented frame to give the existing TS renderer and HUD
what they read today? Since 2026-12-30 it tells the display all that TypeScript's
engine tells it (`PROGRESS.md`, "What the display is told"), and its cost was
measured again: "With everything told", below.

**Answer:** the worker's side is 5-50 µs, 12-15 times less than today's
`DeltaFrameEncoder`, and does not lower the rollback speedup (K=8 ratio with it:
12.4× to 18.7×, against 13.2× to 19.0× without). The display's own
`applySimulationFrame` becomes the largest part of the bridge. The **state hash**
is the item that does eat into the speedup (below).

**How old these figures are:** all of this section was measured on 2026-12-24 with the prototype (7b424e0b7). Beams were in those messages; what came after was not: the components of the later
stages, and what the engine has become since. To be measured anew with the last timings. A message measured between e3ce944e0 (2026-12-24) and ac3e1b26 (2026-12-28) would be **without beams**
(see the end of this section); no figure in this repository is known to be from there.

### What crosses today

`SimulationBridgeHost.stepAndSnapshot(count)` answers each presented frame with a
`SimulationFrame`, by Comlink `postMessage` (structured clone). At 60 Hz that is
one tick per frame, two at 2x speed, up to six when catching up (twelve at 2x); a presented
frame without a tick gets nothing (the display extrapolates).

| part | content |
|---|---|
| `added`, `removed` | new entities with every component; uuids of the gone |
| `changed` | per entity, each component whose encoded form differs (as JSON) from the one last sent, and removed component names |
| `packedProjectiles` | every shot, every frame: Float32 × 8 (x, y, vx, vy, angle, age, weapon, id); transferred |
| `time` | TimeResource |
| `events` | about 40 registered types (`registerSimulationBridgeEvent`), encoded |
| pacing, roomSpeed, leadMs, resyncFailed | the host's room clock; not simulation state |

What ships is **every serializer-registered component** of every entity but the
`singleton`, whether or not anything reads it. `applySimulationFrame` writes it into
the display world, and the renderer, status bar, radar, target and escort panels
read components there; none reads the simulation directly. ShipPhysics is
re-derived in the display. Not per frame: `status`, `entityHashes`, `rewind`,
`resync`, `perfCounters`, and the first frame of a system (everything).

Per frame, one tick each, 600 ticks (`bridge/survey.mjs`):

| scene | entities | changed | shots | what changes |
|---|---|---|---|---|
| bench10 | 14 | 7.7 | 22 | |
| bench50 | 54 | 35 | 84 | |
| bench110 | 132 | 102 | 242 | MovementState 102, Shield 39, NpcComponent 27, WeaponsState 5; 2 events |
| bench200 | 204 | 156 | 369 | |
| dense110 | 114 | 117 | 550 | MovementState 114, NpcComponent 103, Shield 90, WeaponsState 14; 17 events |

(Entities: at the first frame. dense110's number grows, so more than 114 can change.)

### The encoder

`crates/bridge` writes the same frame as a delta into flat buffers (`ops` u32,
`nums` f64, `shots` f32, new strings); the format is in its header.
`sim_wasm --features bridge` exports it (off by default: the benchmark artifact
does not have it). `packages/nova/src/rust_engine/frame_message.ts` copies the message out of linear memory
into one transferable buffer, `frame_decoder.ts` there rebuilds the `SimulationFrame`, and
the unchanged `applySimulationFrame` takes it. Each entity has a shadow of the
typed state last sent, per component group; equal groups are skipped, others are
encoded with the digest's encoders and compared. The encoder is outside
snapshots, so after a rollback the next frame is just the difference to what the
display has.

**Check** (`bridge/check.mjs`): each frame against the real `DeltaFrameEncoder` and
event queue, value by value. All 74 scenes agree at one frame per tick, at one per
3 ticks, and with an 8-tick rollback before every frame; the five benchmark scenes
agree too (dense110 with the rollback). Three deliberate mutants were caught, one of
which only broke deltas. (That was on 2026-12-24. Nothing ran it again until 2026-12-28, see the end of this section; since then `tiny.sh` does, on four scenes.)

**Not covered by the figures of 2026-12-24 below:** 49 components and 37 events, which it did not
send then. The benchmark scenes emit none of those events, and the synthetic data
has no fire sounds, so SoundEvent (about one per shot fired on real data) is absent
(scene `weapon_sounds` has some).

### Cost per presented frame

Chrome 159 headless, dedicated worker, one tick per frame, ticks 60-540; mean µs per
frame, GC included, median of 4 rounds (range). The box was shared (load 5-15) and
the second round was disturbed: the top of the ranges is mostly that round. The
stages have timers between them; without the inner ones the worker's part measures
up to 25% less. "Display" ran in the same worker, on a display world with no
systems and no renderer.

| scene | | step | worker: encode + copy + send | display: receive + decode | display: apply | KiB |
|---|---|---|---|---|---|---|
| bench10 | TS | 40 | 36 (33-44) | 11 | 6 | |
| | wasm | 3.7 | **4.6** (3.5-5.0) | 2.1 | 4 | 1.6 |
| bench50 | TS | 136 | 138 (133-158) | 39 | 28 | |
| | wasm | 13 | **9.7** (9.0-13) | 4.8 | 20 | 6.8 |
| bench110 | TS | 393 | 402 (370-507) | 117 | 116 | |
| | wasm | 39 | **26** (24-32) | 12 | 94 | 21 |
| bench200 | TS | 644 | 617 (582-1163) | 186 | 255 | |
| | wasm | 64 | **42** (39-55) | 22 | 222 | 38 |
| dense110 | TS | 1550 | 743 (663-1335) | 209 | 364 | |
| | wasm | 132 | **50** (45-61) | 28 | 287 | 47 |

Native (one core, µs): encode 0.84 / 4.2 / 13 / 24 / 24 for the five scenes, beside
steps of 2.2 / 11 / 30 / 52 / 93; the memory copy is under 0.7.

Next to the rollbacks of `RESULTS_DENSE_PERF_2026-12-24.md` (one rollback and one
bridge frame in the same presented frame), TS / wasm:

| scene | K=8 rollback, µs | ratio | + worker side | + display side too | K=60, µs | ratio | + worker side | + display side too |
|---|---|---|---|---|---|---|---|---|
| bench10 | 385 / 29 | 13.2× | 12.4× | 11.0× | 2299 / 206 | 11.2× | 11.1× | 10.9× |
| bench50 | 1800 / 107 | 16.8× | 16.6× | 14.2× | 10140 / 778 | 13.0× | 13.0× | 12.7× |
| bench110 | 5560 / 321 | 17.3× | 17.2× | 13.7× | 31051 / 2285 | 13.6× | 13.6× | 13.1× |
| bench200 | 10835 / 570 | 19.0× | 18.7× | 13.9× | 51531 / 3937 | 13.1× | 13.1× | 12.5× |
| dense110 | 15953 / 1031 | 15.5× | 15.4× | 12.4× | 97034 / 7804 | 12.4× | 12.4× | 12.0× |

(Ratios of the medians, so they can differ from that file's median of ratios.) The
display side is on the main thread, so it does not add to the worker's time; that
column is total work.

On a frame with no rollback the bridge is not small beside the wasm step: the
worker's side is 40-120% of one step. Together they are 180 µs in dense110, about
1% of a 60 Hz frame, against 2.3 ms today.

`apply` is the same function with equal input on both sides, yet costs TS more
(dense110: 364 against 287; in Node 956 against about 450). Cloning the wasm frames
first, as TS frames are, did not change it. A likely cause is garbage collection
with the whole TS world in the same heap, which would not be so on the main thread;
not established. Count `apply` as unchanged by the bridge.

The first frame of a system (everything): encode and copy 56-430 µs against
100-1400, decode 53-275 against 205-2075 (that TS figure is its clone).

### With everything told (2026-12-31)

`bridge/measure.mjs` again, before (95c28f502) and after the engine tells the display every component and event, in
Chrome 159 headless on the shared box (load 5-16 of 32 cores): one tick a frame, five interleaved rounds of before, after, before
once more, TS. Mean µs a frame, median of the rounds (range). "Worker" is encode, copy and send; "display"
receive and decode. `sounds110` is dense110 with fire sounds.

| scene | | worker | display | apply | KiB |
|---|---|---|---|---|---|
| bench10 | before | 5.3 (4.7-6.1) | 2.7 | 4.0 | 1.58 |
| | after | 5.6 (4.9-5.9) | 2.7 | 4.0 | 1.59 |
| | TS | 38 (33-41) | 12 | 6.3 | |
| bench50 | before | 11.4 (10.9-13.5) | 5.2 | 21 | 6.76 |
| | after | 13.4 (12.1-14.4) | 5.8 | 23 | 6.76 |
| | TS | 153 (130-170) | 43 | 33 | |
| bench110 | before | 31 (29-35) | 13 | 98 | 21.28 |
| | after | 33 (30-35) | 13 | 98 | 21.28 |
| | TS | 451 (378-539) | 121 | 133 | |
| bench200 | before | 51 (46-65) | 23 | 235 | 38.32 |
| | after | 56 (48-57) | 24 | 241 | 38.33 |
| | TS | 888 (586-1167) | 206 | 347 | |
| dense110 | before | 62 (53-74) | 29 | 298 | 46.73 |
| | after | 60 (54-68) | 28 | 295 | 46.73 |
| | TS | 991 (872-1187) | 225 | 457 | |
| sounds110 | before | 62 (52-71) | 28 | 296 | 46.73 (without the sounds) |
| | after | 67 (57-69) | 30 | 304 | 47.22 |
| | TS | 972 (666-1284) | 226 | 436 | |

The worker's side after against before, round by round: 1.01 (dense110) to 1.11 (bench50) at the median; the two runs of
"before" against each other 0.94 to 0.98, single rounds 0.79 to 1.26. So it costs a few per cent more, 5 µs a frame at the
most, and only bench50's is more than this machine's noise (above 1 in all five rounds). The first
frame of a system is as it was to encode (84-575 µs) and up to a fifth dearer to decode (74-343 µs).

These scenes have no players, so most of the 49 components are not in them: the figures say what it costs to look for
them, and `sounds110` what a dense fight's sounds do. A crowd of pilots with missions, cargo and
escorts was not timed.

### hashSimulationState

Already ported: `sim::digest` (wasm export `digest()`) gives the same 32-bit hash,
checked by `parity.sh` on every scene every 60 ticks; both engines also ended each
measurement here on the same hash. µs per hash, Chrome (median of 4), and what it
does to a K=60 rollback, which always crosses one hashed tick
(`STATE_HASH_INTERVAL` = 60, resimulated ticks too):

| scene | TS | wasm | native | per tick, wasm | K=60 ratio without → with the hash |
|---|---|---|---|---|---|
| bench10 | 91 | 67 | 24 | 1.1 | 11.2× → 8.8× |
| bench50 | 271 | 148 | 81 | 2.5 | 13.0× → 11.2× |
| bench110 | 820 | 360 | 220 | 6.0 | 13.6× → 12.0× |
| bench200 | 1275 | 541 | 357 | 9.0 | 13.1× → 11.8× |
| dense110 | 1670 | 693 | 452 | 12 | 12.4× → 11.6× |

The hash is only 1.4-2.4 times faster than TS: it mixes every character of
every component name and string, as TS defines it. The ratio stays above 5×, but
this costs more than the bridge. Untried levers: carry the FNV state over constant
runs of text, or let both engines hash something cheaper (a protocol change).

### TS-applicable (TS is unchanged)

1. ProjectileCollisionEvent and ProjectileExplodeEvent carry the whole weapon record
   (about 2 KB of JSON, two per hit): some 35 KB per frame in dense110. The wëap id
   would do; the display has the record.
2. NpcComponent is re-sent almost every tick for almost every ship in a crowd. The
   display reads only `mode`, `destination`, whether `departHeading` is set, and
   `areaCloak`. DamageAttribution and JammingComponent have no reader in `display/` or `client/`.
3. A small bug: DeathEvent and ZeroArmorEvent carry the live TimeResource by
   reference, so in a frame of several ticks (2x speed, catch-up) all of them arrive
   with the last tick's time. `ShipSecondaryExplosionSystem` starts its schedule from it,
   by as many ticks late as the frame had after the event (at most 11). Repro: `scenes/ai2_hulls.json`, tick 489, then one more
   `world.step()` before the frame: `events[i].data.frame` goes from 489 to 490.

### Rerunning

```
. <env: TMPDIR, CARGO_TARGET_DIR, NODE_ENV=production>; cd rust
cargo build --release -p sim_wasm --features bridge,raw_step --target wasm32-unknown-unknown
node bench/bridge/check.mjs <that wasm> <parity.sh outDir>... [--every N] [--rollback]
node bench/build_ts_bundle.mjs <bundle.mjs> bridge/ts_host.mjs ../ts_harness/scene_world.mjs
node bench/bridge/measure_node.mjs <bundle.mjs> <seed.json> <scene.json> <inputs.json> ts|wasm [<wasm> <bundle.json>]
node bench/bench_chrome.mjs <jobs.json> <outDir>     # jobs with "worker": "bench/bridge/worker.mjs"
taskset -c 20 $CARGO_TARGET_DIR/release/bridge_bench <bundle.json> <inputs.json>
```

### Strings that must last

The encoder notes where a string lies and reads it when the message is done (`Interner`), and state, digest and trace see nothing of it if that was wrong: a person's
booty was once told from a string that was freed. What leaves the engine as an address, and until when it is good, is at the head of `crates/sim_wasm/src/lib.rs`. Three things look:

- the compiler: `digest::Sink<'d>` takes strings of the program and of `Data` only, `str_parts` those that are made for the message, and what the bridge writes by itself goes through `Wire::known`,
  which takes the room's only;
- `ts_harness/display_texts.mjs <wasm with the bridge> <baseline bundle.json>...`: every value that the display is told, against TS's, after all that is free in the memory was written over (in `tiny.sh`, and for every
  joiner of `scene_baselines.mjs`; plant 566 brings the fault back);
- `bench/bridge/told_asan.sh <bundle.json> <inputs.json>...`: a message a tick natively under AddressSanitizer, with rollbacks and `forget_unused`. It was seen to catch that fault (2026-12-28: heap-use-after-free in
  the read, on a person's grant).

### What the display is not told, and how that shows

Four faults were found in review 14 and by the checks and the reading that came of it. Rollback, digest and state know nothing of them:

- a pilot's `MultiplayerData` and `PlanetTargetComponent` are encoded from groups that no mask followed. The display heard of a change only once this peer had freed something, for then all is encoded anew;
- a beam was in none of the lists that the encoder goes through, from e3ce944e0 on, which gave the beams a list of their own in `KindIndex`; before, they were in `rest`, which the encoder reads;
- a mission's ship that is still in hyperspace (`PendingMissionJump`) was told at once. TS's encoder leaves it out until the tick on which it arrives: it has no `MovementState`, so a display would draw it at
  the origin, list it and beep for it. (`display_texts.mjs` even asked for it.)

Why `bridge/check.mjs` did not see the beams: it can, and `beams` was among its 74 scenes, but it was last run some ten hours before e3ce944e0, by hand, and no script ran it. It could not have been run on the
later scenes either: it played no player's records, and the first component not sent yet would have ended it. Now it plays them, and allows no difference at all. (Until 2026-12-30 it allowed what the bridge did not send yet.) Whatever only one side tells, be it an entity, a component or an event, is a mismatch and is named, also what the bridge tells and TS does not. `tiny.sh` runs it on every scene that it
plays, with a rollback before each frame; without scenes on `pilot_records`, `capture_contest`, `beams` and `mission_jump_in`, there also with three ticks to a frame. `bridge/met.mjs` adds up what was met over all the scenes and names what
is in no scene: of those nobody has compared anything. It fails on one that is not in `NEVER_TOLD` (ts_harness/display.mjs), which says of each why no frame can have it.

First run over all 307 scenes (2026-12-28): every frame agrees but in one scene, `person_one_form`. A person who becomes one of the cast again has the same name in another place of the memory; the bridge numbered its texts by their place, so it told
`PersComponent` once more with nothing changed. Now equal texts have one number. Met by no scene, now that `weapon_sounds` has the `SoundEvent`: `GateArrival`, `PendingMissionJump`, `ControlEvent`, `ControlState`, and
`Projectile`, `ProjectileData` and `JamDecisionComponent`, which are the shots', and those cross as numbers in their own lane.

What looks now, beside that: `whatever_is_read_is_followed` (crates/bridge) takes each group from each entity of the fixture's rooms and puts another's in its place, and wants the display to hold what a new one is told, so an encoder that reads
a group which its mask does not follow fails there; a build with debug assertions counts the entities; `a_ship_in_hyperspace_is_told_when_it_arrives` asks each tick who is told; `display_texts.mjs` wants every entity, shot and component of TS's baseline told, and with
`--one-room` the same of a display that followed the room there; `display_follow.mjs` compares one whose peer goes back and frees with one whose peer only plays.

## The last timings (`last.sh`)

One script for all that is timed in Chrome after the port was done, TypeScript and Rust by turns: `rust/bench/last.sh prep`, then `rust/bench/last.sh` (its head says what each part is; a part can be run by itself).
Real data goes to the git-ignored `rust/out/last` and stays on the machine. `table_public.md` there is of the made-up fights alone and may be committed.

- **Every sample has a browser context, a page and a worker of its own.** Seven rounds (display and memory: three), and the engine that begins turns by one from round to round.
- **`rows.tsv`**: a line a figure with the seconds since 1970 between which it was taken. `LAST_OUT=<file of windows>` leaves out what overlaps a disturbed window when the tables are made; nothing need be run again.
- **A time counts only if the room was TS's**: digests from `last_prep.mjs`, by TS in Node, before any clock. `protocol` compares every 30th tick and its own rollbacks, the others their last tick. A row with `same` 0 is
  not in the tables, and both the run and the table end with 1. The digest is taken outside the clocks.

Where the clocks run. In all of them the texts and objects are in the worker's memory before:

| Part | TypeScript | Rust |
|---|---|---|
| fights, rooms | `protocol.mjs`: the reduced world | `protocol.mjs`: the engine by itself. `rust-own`: with the records alone that the fight reads |
| load | from the records and the baseline **as objects** to the first step: the data's caches, `makeSystem`, the baseline's data and its restoring | from the tables and the room **as texts** to the first step. Told apart: compile, instantiate, the tables, the room. Writing the texts is not in it |
| join | from the bytes of the game's `catchUp` message: decoding (`from the bytes`), then the room. The system stands already, as in a client that waits for the message | the same bytes, the same decoder; then the room's text is written (`the text`) and read. The tables are loaded already |
| ways | | the tables and the room as in `load`; 60 steps with a snapshot each; 36 rollbacks of 60 |
| display | the sender: encode, pack, send; the screen: receive, decode, apply | the same. The first message, which is whole, stands apart |
| memory | the script heap after a collection, with 360 snapshots | the wasm memory's size (it never shrinks), and the script heap beside it |

- `caught up at 1x, 2x` is computed (`caughtUp` of `ts_harness/catch_up.mjs`) from the loading and the time of each of 480 ticks: the room was 1000 ms ahead when the bytes came, and goes on. The message's log is empty,
  for these fights have no records.
- In `load`, `join`, `ways` and `memory` TS has the world of a client with all its systems; in `fights`, `rooms` and `display` the reduced one, whose systems are those that Rust has.
- The size of TS's message is counted in Node by `v8.serialize`, which is what Chrome's structured clone writes; Chrome tells no size.
- The ordinary rooms: `stock` and `installed` are 40 computer's ships of 40 hulls. `battle` is a room of recorded play with plug-ins, chosen by a rule that asks for ships and shots and for no time (head of
  `last_prep.mjs`), and goes on from its recorded baseline with nobody at the keys; TS makes it as a joiner does.
- `prep` is done once, and its rooms are kept in `out/last`; the other parts refuse to run on what was made of other sources.
- `seeded.mjs`: a page's data that begin with a seed don't come to an end over a weapon that is its own submunition (`WeaponGettable.get` in `simulation_game_data.ts` goes round). The bench gives the seed's weapons as loaded.

## Files

| file | role |
|---|---|
| `run_all.sh` | the one command |
| `gen_scenes.mjs` | scene generator |
| `make_seed.mjs` | GameDataSeed of the whole synthetic set (TS data path without a server) |
| `protocol.mjs` | the measurement protocol (all JS-hosted engines) |
| `ts_engine.mjs` | TS adapter (+ the RollbackSimulation cross-check) |
| `wasm_adapter.mjs` | wasm adapter |
| `build_ts_bundle.mjs` | esbuild bundle of the TS adapter + protocol |
| `bench_node.mjs` | one engine x scene in Node |
| `bench_chrome.mjs`, `chrome/` | jobs in headless Chrome's worker (static server, puppeteer-core, CDP trace) |
| `native/` | native bench binary (`bench_native`, workspace member) |
| `report.mjs` | results.json + results.md |
| `profile_ts.mjs` | CPU profile of the TS reduced loop + analyzer |
| `quick_native.sh`, `native/quick_report.mjs` | the one-minute native step/snapshot/restore/rollback check + compare |
| `node_ratio.sh`, `ratio_report.mjs` | wasm against TS in Node at K=60, sparse and dense scenes side by side |
| `ts_profile/` | per-system TS timing and entity/pair counts of the full benchmark and of scenes, through a load hook |
| `real_bench.sh` | the real fight in Chrome's worker, local only (output in `rust/out/real_bench`) |
| `last.sh`, `last_*`, `seeded.mjs` | the last timings (section above) |
| `real_probe.mjs` | what the slice refuses of the real-data fight (output only in `rust/out`) |
| `bridge/` | the display bridge prototype: survey, check, decoder, measurement (section "Bridge") |
