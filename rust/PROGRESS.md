# Full simulation port: progress

Resume from the branch alone: this file, `REPORT.md` (phase 1 result and the
plan), `README.md` (design), `bench/README.md` (benchmark method).

## Mandate (phase 2, approved 2026-12-23)

The hub relayed Matthew's go: "If we get more than 5x, you can port the rest
of the simulation, and I'll read the report when I get back." Phase 1 measured
6.7–22.5×.

- **Scope:** REPORT.md plan steps 1–6. Of step 7, only two parts:
  `hashSimulationState` produced identically by Rust, and a measured
  prototype of the per-frame bridge cost.
- **Out of scope:** renderer, landed screens, native app, wiring Rust into the
  game, wire protocol, mixed-client rooms, any switch-over.
- **Measuring (no longer a gate):** re-benchmark after each major step and
  after each track merge (so a regression traces to its track), and run
  `bench/quick_native.sh --compare` at every merge (baselines in
  `bench/quick_baselines/`). Always report both rollback and resim, including
  when they fall below 5×. bench110 (110 NPCs, the game's real cap of 128
  ships) is the relevant figure; bench200 stays as a stress test.
- **Ruling, Matthew 2026-12-23 (via the hub), verbatim:** "I think it's still
  good enough that it's worth continuing to the end even if it can't reach the
  5x speed bar. We can also bring in neon sparingly (but when we do, let it
  run) once 5.6 can't make any more performance progress (I've found neon is
  quite good at perf optimization, although maybe opus 5.6 is better now.
  Haven't tested enough to know for sure)." So:
  - 5× is not a stop condition: port the whole simulation. Parity stays
    bit-exact and is never traded for speed.
  - Performance work uses Opus 5.6 (claudeAgent `claude-opus-5-6`; commits end
    `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`); new porting
    agents may use 5.6 too.
  - Gemini 4 Neon (antigravity `gemini-4-neon`) only after 5.6 has stalled,
    sparingly; preferred as one run at the end on the complete simulation.
    Tell the hub before starting it. Give it one broad goal, its own worktree,
    an otherwise idle machine, and don't interrupt or time-box it. Its work
    goes through the parity scenes, soaks, quick_native and an independent
    review before merge. Commits end
    `Co-Authored-By: Gemini 4 Neon <noreply@google.com>`.
  - Matthew wants 5.6 and Neon compared: log every performance agent in
    "Performance agents" below (whoever goes second starts from a harder
    baseline).
- **Perf-pass targets (hub, a goal not a gate):** ≥7× rollback and ≥5.5× resim
  at K=60 for bench50/110/200 on the newest stage; memory stays below the TS
  heap; wins the TS engine could adopt equally are listed as TS-applicable and
  not counted as Rust advantage.
- **Reports:** merge each track after rerunning its checks. Report to the hub
  after the performance pass (5.5 step + the 5.6 pass) with the full-AI agent
  split and a speedup projection (for information; it does not decide whether
  we continue), then start full AI. Report earlier if a track proves
  disproportionately hard or something needs Matthew.
- **Unchanged:** nothing to main or origin; the reference Mac is offline;
  unsupported input is refused loudly at load.

## Oracle

The TS oracle is pinned at `19926c6b` (forgejo/main on 2026-12-30; before it `3d226d0c`, 2026-12-25, against which everything until the port's merge was checked, and `636ebbb2`, the end of wave 4: #482-#484, the multi-jump fix, TS speedups; `6ea1ade8`, `743cb475`, `2113c173`). **Speedups measured before the move are against 6ea1ade8**, those after it against 636ebbb2, which is faster in crowded fights (hub: about 20% at 110 ships).

**`packages/` is not identical to main's.** The engine's source is the same, so the oracle holds, but three files
of the synthetic scenario differ, with records the scenes here need (eef8f0c7, 76d15495, 99969927):
`novaparse/src/synthetic/resources.ts`, `universe.ts` and the `Synthetic Data.ndat` made from them. They would come
along in any merge. Check with `git diff --stat 19926c6b -- packages`.

Main is merged only at milestones. Merge log, with what each merge made us
re-port:

| date | main commit | re-ported |
|---|---|---|
| 2026-12-24 | 743cb475 (from 2113c173; 9 commits: #479 capRefused fix, faster TS rollback with query rows mended in place) | #479 (experiment/rust-core-cap479): fire/fireFromEntity's `null` for an engine-limit refusal and WeaponsSystem's per-ship local; the simultaneous-fire refusal lifted; `limits: "original"` scenes (RoomRules entity); scene `cap_refused`, soak `--refusals`. Everything else identical at the new pin. Speedups from here are against this TS. |
| 2026-12-24 | 6ea1ade8 (from 743cb475; a79a08c7 #481 `reassignCapturedWing` sweeps only ships, plus the TS collision pass: hit rules before shapes, target-only fuses, beam axes, PD asks the missile's target first; no state/hash/wire change) | merged after wave 3's A, B and C, before the dense pass. #481 ported by track B (cd843850): the fixed sweep replaces the panic, scene `escort_capture` (two captures with missiles and a submunition in flight, wing regroups). The collision pass needed nothing: 74/74 scenes, collision_diff and 13 soak seeds identical at the new pin. |
| 2026-12-24 | 636ebbb2 (from 6ea1ade8; #482 6ca6f255, #483 f4ac984c, #484 d25a2e88 and 84080057, the cancelled multi-jump, TS speed changes: npc_sides.ts, PD missiles by target, reused lists, INERTIALESS velocity) | at the end of wave 4 (106c1331). 12 of the 141 scenes needed the ports. #482: only the weapon selected now can fire (mission_protect, pilot_records, pilot_spawn_bits, player_controls, player_landing). #484: a hull needs a MovementState; a mission ship, from genesis or brought in flight, gets its hull, posed, as it arrives (six mission scenes failed at load; `mission_jump_in` now shows no hit at the origin, `mission_accept_jump_in` the same for ships accepted in flight, which soak seeds 627 and 631 found); 84080057's defenders and witnesses already matched (`mission_hyperspace`). 636ebbb2: a cancelled jump gives back all its hops (`player_jump`, whose digest at tick 60 caught it, and the new `player_jump_cancel`). #483 needed nothing: the outbox stamps an event with its own tick's time. The speed changes changed no result. |
| 2026-12-25 | fd10df99 (from 636ebbb2; outfits that slow a ship stop it at worst: `applyOutfitPhysics` ends with `speed = Math.max(0, speed)`) | merged on experiment/rust-core-nopanic-clean. The same clamp ends `derive_ship_physics`; scene `slowed_below_0`. The other 157 scenes needed nothing |
| 2026-12-25 | 3d226d0c (from fd10df99; acceleration and turn rate stop at 0 as well) | merged on experiment/rust-core-nopanic-clean. The same two clamps in `derive_ship_physics`; `slowed_below_0` extended. The other scenes needed nothing |
| 2026-12-30 | 19926c6b (from 3d226d0c; a20703bc) | on `rust-oracle`. **The bound of a chain of submunitions** (8b0a4bc8): `submunition_chain_ends`, `weapons.rs`. **#500**, what a prize is known by: `Identity`, `Stamp`, `is_original_of`, `player_escorts/mod.rs`. **#505**: the reader keeps a beam's submunition, `novaparse/src/resources.rs`. Nothing in the engine for the rest: **#490** (the landed screens; the engine derives what an arriving ship lacks), **#496, #497, 0b6bd919** (staging: Rust has every wëap from the load on), **#499, #501** (host and client; the records carry the fresh ids and the stamped clocks). The harness: `docked` ships are staged after an upgrade, `BY_HAND` for `bombs_spawned` and `joiner_lacks.mjs --stage` are gone. Scenes `loops_limits`, `loops_ring`, `loops_beam`, `loops_file`, `escort_identity` (was `ts_bug_escort_identity`), `escort_identity_copies`; plants 510, 511, 562, 563 and 620 to 635. The other scenes needed nothing. After the review: a submunition without a `limit` has 0, as in TS (`scene.rs`, scene `loops_unfired`, plants 637 and 638) |

Known-wrong TS, ported as-is and kept isolated: `assistWillingness`
(reputation/hail.ts, Forgejo #478).

## TS bugs found (reported, not fixed)

| found | where | what | reproduction | status |
|---|---|---|---|---|
| phase 1 | `weapon_plugin.ts:597` (`capRefused`) | stale refusal flag shared on the weapon entry | REPORT.md | fixed on main (#479, 743cb475), ported |
| wave 3, track A | `encounters/boarding_plugin.ts:1244` `reassignCapturedWing` | treats a captured ship's own shots in flight as bay fighters: on capture it strips `Source` (and by the code `Owner`) from its live missiles and gives them an NPC brain | a pirate with disable-only guns captures a trader whose slow, long-lived missiles are in flight (track A's gitignored scenes `rust/out/bug/wing0..3.json`; capture at tick 1302 in one) | fixed on main as #481 (a79a08c7: skips anything without `ShipDataComponent`), the oracle since 96305ae3; ported (scene `escort_capture`) |
| wave 4, missions track | `missions/mission_ship_plugin.ts` PendingMissionJump and `core/collisions_plugin.ts` | a mission ship still in hyperspace (no MovementState) already has a hull, never posed, so it is hit at the origin: a shot crossing (0, 0) lowers its shield and becomes its aggressor before it arrives | `scenes/mission_jump_in.json`: at 6ea1ade8 j0, due at tick ~90, was hit by gun0 at tick 64 (shield 290 to 282) | fixed on main as #484 (d25a2e88), ported at 636ebbb2; the scene now shows it is not hit |
| wave 4, track P | `weapon_plugin.ts` ControlPlayerWeapons | selecting "none" as secondary while `fireSecondary` is held leaves the old secondary firing | press `fireSecondary`, then `resetSecondary` with it still down | fixed on main as #482 (6ca6f255), ported at 636ebbb2 |
| wave 4, track P | `jump_plugin.ts`, JumpRouteReconcileSystem | a multi-system jump cancelled by a disable puts only its destination back on the route, not the systems it passes through; the next reconcile then drops the hop, which has become no neighbour | scene `player_jump`, player6: route [129,131,129], a 2-hop jump disabled at tick 55 left [131,129], and [129] at tick 56 | fixed on main (636ebbb2), ported; scene `player_jump_cancel` |
| caps design | `communication/simulation_input.ts:534` (`insertRefusal`) | the pilot's own ship is refused, because the room holds its uuid for an entity the peer does not own, and the escorts sent with it are let in: `insertPlayerAndFleet` sends each as an `addEntity` of its own. They follow the ship that holds the uuid, on its payroll, and go when its peer goes. If it is gone before they come, they are orphans: no leader, no payroll, no movement, until their owner leaves | `ts_harness/repro/refused_pilot_escorts.mjs`. The repro applies the client's records to a room; it has no client that answers `inputRefused`. One that knows the old id re-enters (`simulation_bridge_host.ts:2623`). How an honest client gets there is not shown | reported; Rust does as TS does |
| caps review | `core/game_data_ref.ts:232` (`collectGameDataRefs`), through `communication/simulation_input.ts:360` and `communication/simulation_bridge_host.ts:1574` (`stageRecords`) | a record whose encoded entity is a string throws `components is not iterable` while its game data are looked up, before any input is judged. The host tries the whole record again `stagingMaxAttempts` times and then asks for a resync (`:1530`), where that one input should be dropped. A ship of `acceptMission` does the same | `loadInputRecordsGameData(world, [{tick: 1, peerId: 'p', seq: 0, inputs: [{kind: 'addEntity', uuid: 'u', entity: 'x'}]}])`; or `{kind: 'acceptMission', accepted: {…, ships: [{uuid: 'u', entity: 'x'}]}}` | open; Rust drops the input |
| last round | `travel/jump_state.ts`, `brake` | a ship that comes with `JumpSequence.brake` -1 (no client sends it) has NaN for its place and speed from its first tick on | an `addEntity` whose ship has it; both engines do the same, and every digest is alike | not fixed; copied |
| last round | `escorts/bay_plugin.ts`, `startReturnHome` and `ReturningFighterHurtboxDeriver` | a fighter that is launched and called home in one tick (its carrier is captured as it fires) has no hit box yet, so it gets no hurtbox and never one later; who joins has one. It is read only for a carrier whose picture has no width (`CollectableEscortAI`): there the joiner would dock it and the others not | `many_pilots.mjs 42019 --anything --values`, joiners of tick 120 and 240; every digest is alike | not fixed; copied. No data file is known that has such a carrier |
| last round | `server/parsing/game_data_aggregator.ts` `preloadResource` | the hulls are asked for while the outfits are still awaited: one shïp that cannot be loaded (its picture is missing) rejects a promise that nobody waits for yet, and Node ends the process by default | a data file whose shän 128 names picture 128, with no such one; `parser_diff.mjs` holds on, both parsers agree | not fixed; no part of the port |
| last timings | `client/gamedata/simulation_game_data.ts:33`, `WeaponGettable.get` | with data that came by a seed, a weapon that is its own submunition (straight or by others) is asked for without end: the seed fills `gotten`, and the guard looks at `data`. The memory runs full. The server has a guard for it (`system_resources.ts`, `withSubmunitions`) | a `SimulationGameData` made with a `seed` that holds such a weapon, and `data.Weapon.get` of it; seen in Node, not tried in the client | not fixed; reported. The bench goes round it (`bench/seeded.mjs`) |

## Status

- **Systems ported:** 169 / 170; the other one, ReturnToQueue, is not simulation (the full-world list is below; recomputed from the union of the
  `SYSTEM_ORDER_*` stage lists in `crates/sim/src/lib.rs` with the missions stage).
  **That is the step, not the whole port.** What comes into a room is only partly read: see "What blocks live use".
- **Latest speedup** (wasm rollback in Chrome's worker vs the reduced TS world, same slice):

  | run | slice, scenes | rollback speedup | lowest |
  |---|---|---|---|
  | c5344fc4 (wave 4 end: R, P, E, M, X, RP merged; oracle 636ebbb2), full run, 3 passes, idle (`bench/RESULTS_WAVE4_2026-12-24.md`), **TS = reduced world at oracle 636ebbb2** | **missions** (last stage, 169 systems), sparse + dense + missiles110 | K=60 rollback / resim: bench50 12.8 / 11.3×, bench110 12.9 / 11.4×, bench200 12.3 / 11.0×; **dense50 10.9 / 9.5×, dense110 10.4 / 9.4×, missiles110 9.4 / 8.1×**; all K 9.4–24.9× rollback; dense110 wasm 65 MiB vs TS 248 MiB, missiles110 80 vs 336. Real fight (local only) rerun on a quiet box against 6ea1ade8 and 636ebbb2: the figures are kept local | missiles110 K=60 resim 8.1× |
  | 229b1182 (dense perf merge), full run, 3 passes, idle (`bench/RESULTS_DENSE_PERF_2026-12-24.md`), **TS = reduced world at oracle 6ea1ade8** | **escorts** (union, 130 systems), sparse + dense | K=60 rollback / resim: bench50 13.0 / 11.8×, bench110 13.6 / 12.2×, bench200 13.0 / 12.1×; **dense50 11.8 / 10.8×, dense110 12.4 / 11.3×**; all K 11.1–25.5× rollback; dense110 wasm 67 MiB vs TS 247 MiB | bench10 K=60 rollback 11.1×, resim 10.2× |
  | ea78be1a (wave 3 end: A, B, C merged), full run, 3 passes, idle (`bench/RESULTS_WAVE3_2026-12-24.md`), **TS = reduced world at oracle 6ea1ade8** | **escorts** (union, 130 systems), sparse + dense | K=60 rollback / resim: bench50 13.1 / 11.9×, bench110 14.0 / 12.7×, bench200 13.2 / 12.0×; **dense50 7.7 / 6.5×, dense110 6.8 / 5.7×**; dense110 wasm 67 MiB vs TS 248 MiB | dense110 K=60 resim 5.7× |
  | ec889bba (dense merge), full run, 3 passes, idle (`bench/RESULTS_DENSE_2026-12-24.md`), **TS = reduced world at oracle 743cb475** | ship, sparse bench10/50/50_fire/110/200 + **dense50/dense110** | K=60 rollback / resim: bench50 14.2 / 13.2×, bench110 14.1 / 13.8×, bench200 14.6 / 13.8×; **dense50 7.6 / 6.6×, dense110 6.2 / 5.4×** | dense110 K=60 resim 5.4× |
  | d01ee960 (perf56 merge), full run, 3 passes, idle (`bench/RESULTS_PERF_2026-12-24.md`), TS = reduced world at oracle 2113c173 | **ship**, all-NPC bench10/50/50_fire/110/200 | **rollback 12.7–31.4×, resim 12.1–31.2×**; K=60 at 50/110/200: rollback 15.4 / 15.9 / 16.0×, resim 14.2 / 14.6 / 14.7× | bench10 K=60 (12.7× / 12.1×) |
  | 496e4e98, full run, 3 passes, idle (`bench/wave2_2026-12-23/`) | **ship** (all wave-2 stages), all-NPC bench10/50/50_fire/110/200 | **5.7–15.7×** | bench50_fire, bench200 K=60 (bench110 5.8×) |
  | 496e4e98, same run set | ai slice at HEAD (vs the gate row below) | 5.7–15.3× | bench200 K=60 |
  | 57ab93eb, full run, 3 passes, idle (`bench/RESULTS_AI_2026-12-23.md`) | **ai** (43 systems), all-NPC bench10/50/50_fire/200 | **6.4–17.9×** | bench200 K=60 |
  | 0d3c238f, full run, 3 passes (`bench/RESULTS_2026-12-23.md`) | combat (39 systems), puppet ships | 6.7–22.5× | bench50_fire K=60 |

- **Memory, 360-snapshot ring full** (wasm linear memory / TS heap, MiB). The
  scenes share names across slices but are different scenes: ai-slice scenes
  are all NPCs, combat-slice scenes are puppets.

  | run | slice | bench10 | bench50 | bench50_fire | bench200 |
  |---|---|---|---|---|---|
  | d01ee960 full run (current), bench110 34 / 140 | ship | 20 / 26 | 20 / 58 | 20 / 84 | 48 / 199 |
  | 496e4e98 full run, bench110 91 / 145 | ship | 14 / 26 | 45 / 59 | 55 / 78 | 146 / 219 |
  | 57ab93eb full run | ai | 11 / 25 | 34 / 57 | 47 / 77 | 122 / 187 |
  | 5828ce11 quick run, after compact snapshots | combat | 9 / 22 | 31 / 57 | 47 / 66 | 103 / 185 |
  | 33df894b quick run, before compact snapshots | combat | 19 / 22 | 84 / 57 | 133 / 66 | 317 / 188 |

| domain | state | parity |
|---|---|---|
| parser: shïp/wëap/oütf | done | synthetic and installed data identical |
| flight, weapons, collisions, damage, death | done | 5 scenes bit-exact, rollback native + wasm |
| thin AI slice (target, steer, fire) | done (experiment/rust-core-ai): AI 3 warships, README "AI slice" | 3 ai scenes + 46 soak seeds (8/20/100/200 NPCs × 1200 ticks) bit-exact on trace and digest, rollback native + wasm |
| snapshot memory + full-state layout design | done (experiment/rust-core-layout) | compact snapshots exact (Debug roundtrip every tick + trace + digest rollback, native + wasm); design in README "State layout for the full simulation" |
| whole-state hash (`hashSimulationState`) | done (f8ff6f63) | full TS digest on all 5 scenes, every 60 ticks + in rollback, native + wasm; perturbation test catches a trace-blind 1-ulp change |
| parser: remaining resource types | done (parser2): all 16 sim types but SpriteSheet hulls | synthetic and installed data identical |
| parser: SpriteSheet hulls + Rust-side hull path | done (experiment/rust-core-hulls): README "Data parser" / "Bundle-free hulls" | all identical, synthetic and installed, incl. -0, wasm byte-identical; combat + ai_dogfight pass parity.sh with `HULLS=rust` |
| collision hulls (SpriteSheet from rlëD) | done (f153bbc5) | hull diff identical on all sheets, synthetic and installed; wasm byte-identical; combat + ai_dogfight pass with Rust-derived hulls (`HULLS=rust parity.sh`) |
| groups prep (SlotTable groups, uuid table, bench110) | done (36eabe0e) | 8 scenes + bench110 + soak; restore +3 µs at 200 ships (uuid table rebuild) |
| combat remainder (beams, bays, PD, ionization, cloak, ...) | done but bays and asteroids (experiment/rust-core-combat2; combat2 = travel + combat remainder, npc spawner refused): README "Combat remainder" | 7 combat2 scenes bit-exact, reduced = full; soak 52 seeds × 20 NPCs (16 with travel departures/gravity) + 3 × 110 NPCs with every option, rollback native + wasm |
| ship/outfit state (fuel, energy, cargo, ShipPhysics) | done (experiment/rust-core-ship): README "Ship stage", combat2 + ship systems | 8 ship scenes (incl. `ship_travel`, `ship_cloak`) + every earlier scene bit-exact on trace and digest, rollback native + wasm; soak `--outfits --rollback` 38 seeds × 1200 ticks at 20 NPCs (with `--arrivals`, `--beams --pd --cloak --ionization`, `--rockets --subs --explosions`) + 7 at 110 |
| travel and spawn | NPC slice done (experiment/rust-core-travel): live planets/singleton/spawner, NPC departure jumps, jump-in and hypergate arrivals, respawn, gravity; README "Travel stage" | 5 travel scenes + soak (`--arrivals`) bit-exact on trace and digest, rollback native + wasm; player jumps/landing, DefenseFleet, reinforcements not started |
| NPC AI (full) | done but pilots' branches (experiment/rust-core-ai2, integrated with encounters): README "Ai2 stage", encounters + 18 systems, miner hulls and defenders included | 21 ai2 scenes and dense50/dense110 bit-exact on trace and digest, rollback native + wasm, reduced = full; soaks (`--rollback --ai2 --asteroids --encounters`, all combat options, `--outfits --arrivals`) 34 seeds × 20 NPCs × 1200 ticks, 6 with `--refusals`, 4 × 110 × 600, and `--dense --ai2 --encounters` 4 × 50 × 900 |
| escorts and fighter bays, NPC side | done (experiment/rust-core-escorts, integrated): README "Escorts stage", the union stage: ai2 + 21 systems, flëts with escorts included; the player's side is wave 4 and refused | 16 scenes and dense50/dense110 bit-exact on trace and digest, rollback native + wasm, reduced = full; soak `--escorts --bays` on top of every other option |
| the real fight (wave 4, track R) | done (experiment/rust-core-real): README "The real fight's features": inertialess followers, lost and cloaked leaders, jamming, submunitions at the nearest target, tractors; no new system, so inside the escorts stage | 6 `real_*` scenes bit-exact on trace and digest, rollback native + wasm, reduced = full; the unmodified 50- and 110-ship fights bit-exact; soak `--real-fleets --real-weapons` on top of every other option, 29 seeds x 20 NPCs x 1200, 3 x 110 x 600, `--dense` 3 x 50 x 600 (and 20 x 20 x 1200 without the two options) |
| player ship, phase 1 | flying and fighting done (experiment/rust-core-player): README "Player stage", "Player scenes and inputs" | 9 scenes bit-exact on trace and digest, rollback native + wasm, reduced = full; soak `--player` on top of every other option |
| player ship and travel, phase 2 | done (experiment/rust-core-player): README "Player stage" lists the seams and what is refused (group 2 has since brought `captureShip` without `escort`, `addEntity` of an escort, and `escortAction`) | 19 more scenes bit-exact on trace and digest, rollback native + wasm, reduced = full; soak `--player --player-escorts --voyages` on top of every other option |
| player escorts (wave 4, track E) | done (experiment/rust-core-player-escorts; the player's jump, landing and gates wired in phase 2 of the player track): README "Player escorts stage" | 9 scenes bit-exact on trace and digest, rollback native + wasm; soak `--player --player-escorts` on top of every other option: 34 seeds × 20 NPCs × 1200 ticks, 6 × 110 × 600 (5 of all `--dense`); native A/B vs f48c64bf, 18 rounds: +0.1 to +1.0% on average, inside the noise |
| encounters and world objects | done but the player's side and defenders' launching (experiment/rust-core-encounters): README "Encounters stage" | 8 scenes bit-exact, reduced = full; soak 48 seeds × 1200 ticks (41 at 20 NPCs, 2 at 50, 5 at 110; 6 of them `--dense`), rollback native + wasm |
| reputation, NCB, missions, economy | done and integrated (experiment/rust-core-missions, on cc8b79d6): README "Missions, reputation, NCB, economy" (what is simulation and what is the client's, the seams) and "Missions stage", player_escorts + 8 systems, the last stage. The player track's hooks are filled: hails, tribute, boarding, jettison, landing, spawn bits. Left: `shipChange` and capability oütfs in a mission's record (refused at load) | 23 scenes, every earlier scene, dense50/dense110 and missiles110 bit-exact on trace and digest, rollback native + wasm, reduced = full; soak: 52 seeds × 20 NPCs × 1200 ticks with every option, 6 without `--voyages`, 3 without `--player-escorts`, 3 without pilots; 3 × 110 × 600; 3 × 50 × 600 `--dense`; native A/B vs cc8b79d6, 11 rounds: rollback_k60 -0.9 to +1.6%, step -1.3 to +2.2%, resim_k60 +0.6 to +2.7%, snapshot -4.1 to +1.2%, no figure over the 3% flag |
| bridge-cost prototype | done (experiment/rust-core-bridge): README "Bridge"; what it does not send: "What the bridge does not send yet" below. Measured on 2026-12-24 only; to be measured anew with the last timings | `bench/bridge/check.mjs` (each frame against TS's encoder), `display_texts.mjs`, `display_follow.mjs`, all in `tiny.sh` |

## Performance agents

Quick native check (`bench/quick_native.sh`, native, pinned, median of 3 rounds,
µs) on the ship stage at bench110 / bench200, before → after, measured by the
agent A/B on its own cores. Later agents start from a harder baseline.

| agent | model | start → end | step | snapshot | restore | rollback_k60 | resim_k60 | kept | rejected |
|---|---|---|---|---|---|---|---|---|---|
| snap | Opus 5.5 | 80560df5 → bdbc517e (merged f67cc3f0) | 59.7 → 54.8 / 106 → 100 | 5.31 → 5.30 / 8.33 → 8.46 | 9.94 → 7.53 / 16.3 → 12.5 | 4572 → 4247 / 8056 → 7552 | 3535 → 3278 / 6394 → 5916 | fused adjacent provider passes; exact early-outs (cloak drop, beams, respawn, jump cancel, PD marker); restore writes only changed slots, groups clear by discriminant | incremental uuid index on restore (slower); hot-field reorder of Components (no change) |
| step | Opus 5.5 | 80560df5 → 68ead6a1 (merged 8c2b55d1, + its index-hint patch 5c00df4d) | 58.0 → 51.8 / 104 → 88.4 (agent, without hint); with hint, coordinator A/B vs the snap merge: 59.8 → 44.8 / 103 → 77.2 | flat (5.62 → 5.51 / 8.50 → 8.49) | flat (8.00 → 7.79 / 13.6 → 13.4) | 4611 → 3746 / 7740 → 6698 | 3495 → 2767 / 6153 → 4507 | fire-control bearing once per ship; aggression defender scan memoized per gövt, flock root once per event; govtDisposition memo; integer grid cells; pose cache; borrowed collider rows; verified uuid index hint | merged grids, occupancy bitmap, split box array, sin/cos memo, other proximity cell sizes, by-reference component reads in steering/fire control (no gain or slower) |
| perf56 | **Opus 5.6** | f66a41e6 → 058e08d4 (measured d089904b; merged d01ee960) | 43.7 → 21.2 / 74.6 → 36.8 | 5.30 → 6.68 / 8.37 → 10.7 (warm; ring 57–75% smaller) | 7.43 → 12.0 / 12.7 → 19.9 (warm) | 3634 → 1719 / 5953 → 2938 | 2637 → 1233 / 4332 → 2173 | 23 changes: branch-free broad phase, pair filter before narrow phase, direct target-only proximity fuse, per-kind lists + movement fused with hull posing, per-axis bit strips instead of the hash grid, twin-delta snapshots, wasm inlining, ... (bench/README.md "The perf56 pass") | collision keys pushed in movement, branch-free sin/cos/atan, hot/cold row split, wasm simd128 / no bulk memory / wasm-opt -O3, other cell/strip/bucket sizes, grown boxes with branchy single-cell query |
| perf56 | Opus 5.6 | f66a41e6 → d089904b | 43.7 → 21.2 / 74.6 → 36.8 | 5.30 → 6.68 / 8.37 → 10.7 (slower) | 7.43 → 12.0 / 12.7 → 19.9 (slower) | 3634 → 1719 / 5953 → 2938 | 2637 → 1233 / 4332 → 2173 | pair filter before the narrow phase; twin-delta snapshots (ring 118 → 29 MiB); per-kind lists; branch-free broad phase, then bit strips; bearing estimate; pass fusions; wasm inlining (all 23 with figures: bench/README.md "The perf56 pass") | keys pushed in the movement pass; branch-free trig; hot/cold split; simd128, wasm-opt and bulk-memory builds; other cell and strip sizes |
| dense perf (dense50 / dense110, union stage) | Opus 5.6 | ea78be1a → 1bdbf5de | 54.7 → 32.2 / 165 → 75.7 | 5.60 → 5.66 / 12.6 → 12.3 | 8.17 → 8.30 / 18.1 → 18.2 | 3807 → 2409 / 10674 → 5546 | 3298 → 1941 / 9662 → 4683 | point defense prey kept in columns, then chained by whom it flies at; leaders' fleets, defenders and side strengths gathered once per hitting system; uuid order by number; beam rules and axes before shapes; own broad-phase part for point defense prey (figures: bench/README.md "The dense pass"). bench10-200 unchanged | proximity-fuse candidate columns; skipping a repeated defender scan; defenders grouped by gövt |
| missile pass (missiles110, new scene, union stage) | Opus 5.6 | f48c64bf → 3bc50c5d | 345 → 177 (native profile; other scenes -0.2 to -2.5% in cycles) | unchanged | unchanged | 41496 → 20452 (wasm, Node, loaded box) | 33557 → 19875 (same) | rocks looked up by place for jamming and homing fuses; other fuses ask the collision pass's strips; lazy normals, convex pairs by their own edges (figures: bench/README.md "The missile pass"). Fixed: turning with a negative turn rate; the TS bench engine ignored scene patches | homing shots skipping other ships in the broad phase; one placement per vertex in the beam raycast |
| full-simulation pass (wings110, missions stage; missiles110 on the union stage) | Opus 5.6 | 70a658bf → e06ac294 | 127 → 105 (missiles110 171 → 167) | 16.8 → 17.0 (19.0 → 19.2) | 24.4 → 25.6 (24.4 → 24.3) | 9124 → 8078 (12089 → 11933) | 7627 → 6359 (10400 → 10103) | in wings: followers by leader, side strengths kept with a player about, shorter flock walks; fuses test distances by the collision keys; one responsible ship per hit (figures: bench/README.md "The full-simulation pass"). First: every inline table sized for the largest data and checked at load (`sim::limits`), ring +0.7 to +1.3 MiB | one sweep for several deletions; tighter beam boxes; beam raycast skipping polygons beside it; later compaction; PGO |
| neon (wings110, missions stage; missiles110 on the union stage) | Gemini 4 Neon | bde654ee → 99b6dffe | 107 → 78.9 (missiles110 171 → 119) | 18.0 → 14.8 (19.4 → 16.2) | 27.0 → 23.0 (24.9 → 19.4) | 8233 → 6186 (12003 → 8618) | 6531 → 4837 (10354 → 7269) | 16 kept perf commits (+ 1 soak fix `99b6dffe`): tight rotated beam AABB + oriented-box check + lazy beam posing; coalesced bucket allied-defender provokes + precomputed gövt tables; zero-sqrt narrowphase + poly-circle AABB guard; dedicated `beams` & `prox_shots` kind indices + ray-side beam pruning; compact snapshot codec + fused decode/reindex; `NonZeroU64` `Uuid`, `Slot` handles & niche-packed core components (Entity 728 → 512 B, ring -5.6 to -48.2%); target/guidance/flock caches + single-sqrt movement; hand-written wasm32 `simd128` strips/NearIndex/narrow/swept/detmath; pre-`frame_and_angle` pose cache + SoA swept buffers; separate `hits`/`pd_hits` + indexed collision dispatch (figures: bench/README.md "The Neon pass") | 11 rejected: 3-range broadphase + `hit_of_ent`; SlotBox/swept-before-skip; oversized `Posed`/2048 pose cache & `push_poly` scalar push; `HurtFilter` & SIMD wrap; `SlotTable<Health>`; shared-bitmask `Components` packing; SIMD Horner trig & inertialess fixpoint cache; SoA `PoseBuf`; snapshot `#[repr(C)]`/`FleetState` variants; solid broadphase ship/govt/target-only filtering (7 variants) |

**After the Neon pass (bde654ee → 6aa3f746): who found and fixed what.** Its own report counted 149
scenes; the commit has 146. Review: an independent Opus 5.6 agent. Fixes: the coordinator (Opus 5.6)
on `experiment/rust-core-neon-fixes`, a second Opus 5.6 agent on `experiment/rust-core-basefix`.
Neon fixed none of these.

| problem | from | found by | fixed by |
|---|---|---|---|
| batched allied provokes read before they were written: nearest-target submunitions, point defense strikes, fuses and beams | Neon | reviewer (fuses and beams by reading; proved by the coordinator) | coordinator, f0bcadad |
| the same at the reinforcement call on a pilot's stray hit | Neon | coordinator | coordinator, f0bcadad |
| unswept beams skipped TS's bounding circle test (crossed or concave hulls only) | Neon | reviewer | coordinator, a2a51182; its radius put right in 62d6543d after the re-review |
| no test ran a SIMD kernel; the collision diff tool ran another path than the simulation | Neon | reviewer | coordinator, 6f543f01, a2a51182 |
| the pose cache outlived its bundle | before Neon | reviewer | second agent, 5479ed23 |
| panic when a peer left a fighter nothing marked (soak seeds 7106, 9120, 9121) | before Neon | Neon's soak (7106), reviewer (cause) | second agent, c9cb9abd |
| a guided submunition's lock read before it was written by a later entry's target search | before Neon | reviewer | coordinator, 62d6543d |

Open, not caused by any of this:
- ~~Spawned gövts that prefer hypergates or start disabled are refused at load~~: ported on
  `experiment/rust-core-gates` (soak seeds 9406, 9412, 9414 pass).
- ~~What spawned ships, missions' ships, their fighters and përs' gifts mount is not checked~~: all
  ships go through `scene::check_ship_weapons` on `experiment/rust-core-gates` (an exclusive wëap or a
  beam's submunitions diverged silently, a submunition that is a beam trapped in a tick).
- ~~Exclusive wëaps and freefall bombs are refused~~: ported there.
- ~~Point defense with its trigger up aimed by the target its AI last chose~~ (seen in the exit point of a
  wëap that fires from the one nearest the target): fixed there, scene `pd_closest`.
- ~~An npc with Credits, boarded as a hulk, was taken over instead of robbed~~ (only a pilot's Credits were
  looked at), and in a room with no pilot nobody saw that the plunderer had let it go (`pacifiedFrom`, read
  only where pilots are about): fixed there, scene `npc_credits`. Of a pilot's other components an npc
  that carries one at genesis lost 18 without a word (`SystemVisit`, `BombFuses`, `CronStates`, ...); they are
  refused by name now, in the missions stage (where a pilot's are read), as the rest were.
- ~~No scene pinned three of the places that ask whom an npc let go (`pacifiedFrom`)~~: `robbed_fights_back` (a
  robbed ship repairs itself and opens fire) fails without any one of them (`hostility.rs` `is_iff_hostile`; in
  `npc.rs`, `provoke_ship` on the ship hit and `HitFacts::pacified`), `robbed_hits_ally` without the last alone.
- Panics a tick can still reach on data nothing checks at load (by reading): `ship.rs:847`,
  `player/outfits.rs:278`, `collision/hull.rs` (frame outside the sheet), `combat.rs` (wëap without
  frames, sheet without hulls), `beams.rs:115` (no `rules.beams`). To be refused at load.

Neon starts from bde654ee, which Opus 5.6 had already tuned through four passes until it levelled off, so its gains are not comparable one to one with the earlier rows.

The coordinator's A/B (`bench/quick_baselines/5c00df4d_step-merge_ab-vs-snap.tsv`) alternates
the two builds in one run, 5 rounds, on a box loaded by another session's browser tests (spread up
to 49%); interleaving keeps the comparison fair, but absolute figures there are not baselines.

## TS bugs that Rust copies until TS is fixed

Filed by the hub as one issue, to be fixed on both sides after the port. **The scenes must change with that fix:** they pass today because
Rust does the same. (Rules that change on both sides after the port, without a scene of this kind: #485, #494, #495.)

| Scene | What |
|---|---|
| `ts_bug_capture_self_destruct` | a pilot who has begun to self-destruct and then moves over into a prize (`captureShip`) lives; the hull left behind stays as an escort without armor, disabled, and never goes up |
| `ts_bug_capture_old_hull` | the hull that a pilot leaves behind takes the prize's uuid, so a second pilot who has a session on that prize moves into the first one's old hull, which the first one loses as an escort |

**Two extensions of NovaJS's stay, whatever the original does** (Matthew, 2026-12-30; undone once by mistake): beams with submunitions, and wëaps that release each other in a loop. A chain releases each wëap at most as often as
that wëap's own `SubLimit` says, and once at least, unless a wëap releases itself; so every loop ends (`combat/submunition_rule.ts`).

Another bug of TS is **not** copied (the hub's ruling): a ship with an oütf or a wëap that the data do not have. TS flies it without ShipPhysics or WeaponsState; Rust refuses the room at load, by
name ("... is not in the data"), and an input that brings such a ship falls. This too changes on both sides together: the id then counts as nothing, and the ship gets the rest. In Rust the refusal is in one
place, `Data::named_outfit` and `named_weapon` (`crates/sim/src/data.rs`).

A late joiner of TS lacked what nothing staged: the wëap of a shot whose firer is gone, the bay of a fighter whose carrier has sold it, the ships of a mission that a set string starts. Repaired on main (#496, #497), and in the oracle
since 19926c6b. `ts_harness/joiner_lacks.mjs` asks TS itself what a late joiner lacks: it makes one with cold caches from each baseline of a room, and tells every read of a cache that missed.

**#503** stays open for what a negative blast radius should mean. TS bounds such a blast as if it were 0 and hits with it all the same; Rust does as TS does (scene `blast_radius_negative`), and both parsers change together after the port.

Not bugs: a pilot who dies after such a move comes back in the class they moved into; and a prize can be taken until the tick in which its wreck goes (scene `capture_states`).

## Open problems

- The real-data fight has nothing refused any more (`node bench/real_probe.mjs`): 50 and 110 ships run bit-exact
  for 600 ticks unmodified. Its Chrome measurement is `bench/real_bench.sh`, local only.

- Step perf pass (experiment/rust-core-step, bench/README.md "Step performance pass"): native step
  -9/-13/-11/-15% at bench10/50_fire/110/200, wasm (Node) bench110 resim_k60 -11%, rollback_k60 -7%, no
  output change. Its `World::index_of` index hint (-11% step at 110/200) was applied by the coordinator
  after the merge; the next step lever is the 664-byte row layout (hot/cold split).
- What of the player's side is still refused, and why: README "Player stage".
- Rust-side creep: on the unchanged ai workload, wasm rollback at HEAD is ~21% slower at bench10 and ~8% at
  bench200 than at the gate (TS unchanged), from snapshot/restore and step growing a little at each of groups,
  travel, combat2 and ship (native sweep in `bench/wave2_2026-12-23/README.md`; snapshot at 200 ships 8.3 →
  14.2 µs). Margin at K=60 is now 5.7×; worth a snapshot/step profiling pass before or with the full-AI wave.
- Refusal lists named components that do not exist, so they never fired: combat2 had
  `ShipControlStateComponent` / `StrictPlayComponent` (TS: `ShipControlState`, `StrictPlay`), and
  combat2/ship/travel listed `Landing` and `GateDeparture` (no such TS components). Fixed at the ship
  merge; `ts_harness/refusal_names.mjs` now checks every `UNSUPPORTED_*` name against the TS
  components. `PendingDeparture` and `GateAnimation` are display-side and need no refusal.
- Asteroids refused (no asteroid
  entities yet). The npc spawner is refused in the combat2 stage (it works in the ship stage: real ionization providers).
- Ship stage on combat2 (579a236c, quick bench, not a quiet box): rollback speedup 5.8–16.7× over
  bench10/50/50_fire/110 (lowest bench110 K=60); memory wasm/TS 14/25, 41/62, 56/82, 90/139 MiB; Node
  bench200 rollback_k8 TS 14700 µs vs wasm 1592 µs, memory 142/210 MiB. Chrome bench200 not run (page
  crash, being investigated elsewhere). Before (ai stage, 76d15495): 6.7–18.1×.

- Native profile, bench200: the four NPC systems
  are ~27 of 85 µs/tick (fire control 11.8, aggression 7.4: an O(n)
  defender scan per damage event as in the TS, decision 4.6, steering 3.1);
  collision is still the largest at 32 µs.
- `insertNpc` refuses past the room's ship cap (110 NPCs / 128 ships); the
  200-NPC bench and soak scenes set `overShipCap` to insert past it.
- Digest cost at 200 ships: 425 µs in wasm vs 1205 µs in TS per call (about 7 µs/tick at one call per 60 ticks).
- Scenes still need a TS-made bundle for everything but hulls (genesis
  entities, time/RNG/id state, system order, statics, rules); list in README
  "Bundle-free hulls". The bundle path's hulls lose -0 to JSON.stringify
  (43 values in the combat scene's sheets); harmless so far, and the
  Rust-derived path keeps -0 as the TS simulation does.

- **Boxes adrift refused at every load, and no check said so** (fixed in 78e79044; `ts_harness/load_coverage.mjs` is the check that was missing). From `c7d62c54` (2026-12-26) on:
  its commit before loads the scenes `adrift` and `player_boxes_adrift` and has TS's digests, it does not. That commit made `known.rs` ask of the room's own entities what until then it asked of ships, and
  had no row for the picture, the hitter and the hull of a box. A baseline in mid-play with a box in it would have been refused as well, so mining broke every late join near it. Why nothing spoke:
  - *Scenes*: four of the six that name debris make boxes in play, `ai2_miners` 28 at a time on average, but every genesis is taken at the end of the first step, when no rock can have broken. None of the 256 bundles had one.
    A scene showed what the engine does with a thing it made itself, never that it can load one.
  - *Soaks, random rooms, hull changes*: the same, they load a genesis and play on. Rollbacks restore a snapshot of the engine's own, which is no load.
  - *Recorded rooms and the survey*: they load baselines, so they could have. In the 209 baselines of the two recordings kept there is no box; 24 of them have rocks. Nobody mines in the sessions.
  - *Component sweep, `tests/known.rs`, `unread.mjs`*: they change or plant what is on the ships of a bundle, or what a scene's bundle has; of no other entity do they ask, and what no bundle has they do not miss.
  - *`refusal_names.mjs`*: it asks that each component is in a group. `CollisionHitter` was: in the refused ones.
- **A carrier with the clock of its bay alone was refused in a baseline.** Whoever has a fighter dock before it has looked at its wëaps (an oütf was granted, so all clocks start over, and the hull is still folded) has a
  `WeaponsComponent` with some of its wëaps. The engine makes that itself in play (`WeaponLocal::absent`, scene `grant_folded`); its loader took all or none. `load_coverage.mjs` cannot see it: each part was there, and only
  together are they odd. `scene_baselines.mjs` over all scenes did, at ticks drawn from seed 1.
- **`derive_ship_change` failed its parity from 3240e360 on**, which had the engine ask for `mission` in an acceptance as TS's codec does: the scene left it out. It has `mission: null` now.
- **Two of our own checks failed on aac05726, and nobody had run them as `tiny.sh` does** (found by the recheck). `unread.mjs` could not play the two scenes with a box in their genesis: its second run gives the
  data another picture, and TS finds whose a picture is by the object. `load_coverage.mjs` passed with recorded rooms alone: a captured person was in those and in no scene (`person_captured` now), and a reason for later
  that fits nothing fails. It counts the fields of what lies in Maps and pairs now, and nothing a puppet has. `tiny.sh --no-scenes`, release and debug, comes before every hand-back (`CHECKING.md` has the list).
- **Plant 424 did nothing in the release profile**: the compiler took out memory that nobody reads. It had been seen caught in a build that optimises less.
- **The list of known refusals was too wide** (`report_rooms.mjs`): "a fighter flying home" also fitted a box that is refused for its `CollisionHitter`. Plant 451 was missed for it.
- **A joiner beside a joiner** (`two_joiners.mjs`): rooms loaded from baselines of different ticks have one digest at every tick and one state at the end. The state by names printed the uuids that a room was loaded with by
  their number, so it was alike only in rooms loaded from the same bundle; it prints their names now.
- **A dump of TS's joiner with a fighter flying home was refused** by `nova_sim same-room`, for the hull that hurts which TS has made for it. No drawn tick had met one; the ticks of the ship inputs (`--at ships`) did.
- **The derive check did not know that an entrant slows down.** Whoever comes out of hyperspace faster than its own top speed has bled off a step of that when TS's half is taken (`decayedSpeedCap`); the check knew it of fighters
  thrown out of a bay alone. In play both engines had it all along (scene `person_brought`).
- **A check that compared nothing passed** (found by the review of steps 3 to 5): `two_joiners.mjs` in a room where no record came late, `scene_baselines.mjs` with not one pair of joiners. Both count now what they did, and 0 fails. The first
  run of it in `tiny.sh` found that `two_joiners.mjs` gave up waiting for a return that was still to come.
- **One person had two forms**, by how a peer came to have them, and a captured one who still had their booty in a save was refused, which would have cost a pilot that escort (scene `person_saved`).
- **A room that counts its ids from 0 again panicked in a debug build** when it came to the id of a prize somebody had brought back; TS puts the new ship in its place (scene `ids_come_round`).
  In TS this is #499, fixed on main in the host: a fleet that comes back to a room on another timeline gets fresh ids. The simulation's rule stays, and so does the scene.
- **A fighter that took over an id did not get its firing group; the entity that came last got it** (found by the review of 1592eef5). `fire_from_entity` took the last entity for the new one, and so did submunitions and beams.
  Behind it were two more, which `take_ids.mjs` and reading found: the list of ships was made anew in the middle of `weapons_system`, which can skip a ship, and a ship that lost its id before its turn fired with what the new
  one has. (Scene `fighter_ids_come_round`; plants 503, 505.) A turret that
  fires after the launch may still aim at the old ship, where it was (scene `pd_fighter_ids`; plants 512, 513).
- **A captured or robbed person could be nobody's for who was there and the cast's for who joined** (found by the same review; scene `person_one_form`).

- **`two_joiners.mjs` lost the -0 of the records** (found when it first ran over recorded rooms): it wrote the log anew with `JSON.stringify`. Both joiners of a scene had the same wrong 0, so nothing showed; beside a peer from the start of the room
  the digests parted. And the state by names showed the name of a room's own entity by its number, which was another in a room that was loaded before `room speed` came: those two names have their numbers first now.
- **A baseline that is no object was a panic, in wasm a trap** (676be899, found by the second review of step 6): an index into a `&mut Value` that is no object panics, one into a `&Value` gives null. `refusals_alike.mjs` had broken everything
  in a baseline but never the baseline itself. The compiler named every such index in the engine (built against a serde_json without them): 22, five of which could meet something else than an object, two in `baseline.rs` and three in the loading
  of a dump. They use `get_mut` and `pointer_mut` now; the rest index what was checked or made just before.
- **`load_time.mjs` measured the wrong thing twice.** Its real starts had the fight's own shïps only, where a joiner's bundle has all, and it kept the bundle taken apart on V8's heap, which was collected on the clock. It has whole bundles now, says
  how many rows they have, and keeps texts only.
- **Two peers of one state may hold it otherwise** (the recheck, seed 43400: a pilot who had called for reinforcements): `calls` was not among what `two_joiners.mjs` lets pass. All such fields were looked for and are named, counted and checked one by one
  now, with who reads them (`plain_state.mjs`, DESIGN_BASELINE 6.6), and a joiner is compared a tick after its baseline too. A ship's explosion had 0 for the color of an ionization that it has not, where TS has 0xffffff: it has TS's since item 3.
- **Three faults of the checks themselves** (found by `tiny.sh` on 49d7f9fa). `plants.mjs --check` could not run from `tiny.sh`, for it copied `rust/` into itself. A target directory that two checkouts share kept the other's engine: cargo goes by
  relative paths and times; `tiny.sh` notes whose it was and has all built anew. And a soak gave a stellar that takes no demands a fleet, which a joiner of TS has not: `scene_room.mjs` leaves it out for all.
- **Item 3, first commit.** A ship's explosion has TS's 0xffffff as the color of the ionization that it has not, and no exception in `plain_state.mjs` any more. `blast_twins` has two wëaps of one name, damage and radius and two shïps of one name and mass:
  who joins while a missile's blast or a ship's explosion is there has another row in `Blast.origin` than who was there, in two of its baselines; without that exception `two_joiners.mjs` fails there. Plant 533.
- **Item 3, A: a room's `limits` and `pointDefense` may change in a run.** `sim::rules` looks up the 'room rules' entity once as each step begins, and holds what it means for that step (`World::in_force`, derived: in no
  snapshot, state or digest). The bundle has TS's whole `ENGINE_LIMITS` (`rules.limits`), and nothing else of the rules: which one is in force the entity says. A bundle from before has the caps of its room's rule alone; it can still
  follow a change of `pointDefense`, and a host's `limits` that it has no table for is an error of this peer with nothing of the tick done, no dropped input. A peer's `roomRules` is dropped as in TS, whatever the bundle has. Infinity (the
  `original` family budget) is written "Infinity"; null is refused by name. Scenes `rules_limits` (shots, submunitions, beams, spawner), `rules_fleet` (the total cap) and `rules_pd`; tests/rules.rs; plants 534 to 539. `beams_novajs` has more than
  the 256 beams of `novajs`; its 5,120 shots no scene has (a test lowers them). The server may remove the 'room rules' and 'room speed' entities (TS `mayActOn`: a peer may not, and nothing in the client or the relay does), and the room then runs
  the defaults. The engine dropped that input if the entity was there when the room was loaded: it follows it now (`rules_removed`, plant 540). An old bundle without the table of the default is an error of that step, with the world put back.
- **Item 3, B: planet-type wëaps (Flags2 0x0400).** All that was missing was the permission: the hit types, the masks and the hulls (`hulls.rs` `look`) were there. Such a shot, blast or beam hits planet-type hulls alone, and nothing else hits those. Scenes `planet_type` (guns, a
  turret, a rocket that splits, a fuse with a blast, point defence) and `planet_type_beam`; plants 542 and 543. The scenes for refusals (`drop_*`, `ts_refusal*`, `caps_visitors`) have a wëap with nine kinds of submunitions for the one that is not ported.
  A difference of TS from the wëap field's words, listed and not fixed: "can only hit planet-type ships or destroyable stellars" (`novadatainterface` weapon_data.ts, `planetType`), but a TS stellar has no `CollisionVulnerability`, so nothing hits one. The same comment
  says that the simulation does not honour the flag yet, which is out of date.
- **Item 3, C: wëaps that destroy the ship that fires them (AmmoType -999).** After such a shot the ship's armor is at its floor, a ZeroArmorEvent is on its way, and no wëap after this one in its list fires in that tick: what came before is away already. The ordinary death
  follows, so a pilot comes back and, with the trigger still held, does it again. A hull that comes apart fires no second one: that shows only on a ship without armor, since any other is disabled by then. NPCs, escorts and fighters hold the trigger until the shot reaches
  (`WeaponState.suicideReach`, its own reach and not its splinters'), and an inertialess one flies into its victim. As a submunition the flag does nothing. A bay may have it: its reach is Infinity, which a snapshot sends as `$nonfinite`, and that is taken for this one field.
  An armed stellar may have one too, and goes on firing: TS makes a stellar without an ArmorComponent (`makePlanet`), and ShipZeroArmorSystem wants a ShipData. Scenes `suicide_fighters`, `suicide_volley` (the order of the wëaps with bursts, `fireSimultaneously`,
  `firesFromClosestToTarget`, an exclusive one and point defence), `suicide_stellar`, `suicide_pilot`; plants 544 to 550. With this no shïp or oütf of the local data is refused any more (`derive_hulls.mjs`).
  In TS, listed and not fixed: `attackStandoff` (escort_command_plugin.ts) has a case for a ship with a suicide wëap that nothing reaches, as its only caller asks for that before; so an escort that is not inertialess flies as any other.
- **Item 3, D: a point defence wëap on a stellar.** It picks its own prey in WeaponsSystem, so the stellar's fire control lets go of the trigger and forgets the target. Its missiles are those that fly at the stellar; its ships are the stellar's enemies (`isStellarEnemy`), and it has no
  second seat to ask, having no NPC brain. One that fires only when provoked shoots at such missiles all the same, and at a pilot who demanded tribute. The room's `pointDefense` rule makes no difference to it: no ship has a stellar for its leader, owner or
  group, so there is nobody else to cover under either; the scenes change the rule back and forth. A pilot's `setTarget` does not lock a stellar in them, so their missiles come from pilots who enter with that lock. Scenes `stellar_pd` and `stellar_pd_beam`;
  plants 551 and 552. With this every system of the local data loads as a room, with plug-ins and without (`real_rooms.mjs`, which has no known reason for a refusal any more). An armed stellar after a ship in entity order stays refused.
- **Item 3, E1: a shot whose submunition is a beam.** The beam starts where the shot was, along the shot's heading, or at the nearest target with `fireAtNearest`, and stays there: every caller of `fireSubs` deletes the shot right after, so BeamSystem never sees the
  beam's source and neither anchors nor turns it. That holds for each end of a shot: its time is up, a direct hit (also on its last tick), the fuse; one that point defence shoots down splits into nothing. A turret or point defence beam without a target is gone at
  BeamSystem's first visit, and has had its place under the cap and its part of the family's budget until then. These beams stop at the lower cap of the room's beams (`limits` `beams.soft`, which nothing read before), a ship's own at the higher. A child that the cap refuses spends
  nothing, and the angles of its burst are drawn all the same. Its Count clock is the usual one, also for a turret beam from an NPC's shot. Found on the way: BeamDamageSystem stamps the beam's `ProjectileFireTime` before it asks for a hit, which shows on beams that a fuse sets
  free. Scenes `sub_beams` (all of that, with the beams lying over their own firer and its fleet) and `sub_beams_cap` (both `limits` rules); plants 553 to 557.
- **Item 3, E2: a beam with submunitions.** No file of the game gives one; the readers take it from a file since #505 (the synthetic Seed Lance). A beam whose time is up splits as an expired shot does, from the far end of its ray, whatever it lies on; one that loses its target ends without. It counts itself
  under the cap while its children are born, and has no speed to give to a rocket. The children come behind the beams that this BeamSystem goes over, so a beam among them has its first visit in the next tick, but it hits in this one. So does a shot: it is posed after BeamSystem
  (`hulls_of_new_shots`), as our hull updates of shots are fused with MovementSystem, before it. Scenes `beam_subs` and `beam_subs_cap` (both `limits` rules); plants 558 to 561.
- **The order of `SubCounts`** (found by review 13, a fault of ours in the state alone, no result differed). TS's map gets a 0 for a wëap that is merely asked for its count (a DefaultMap), and that decides its order. Ours holds no zeros, so a joiner, who took TS's order, had another
  state than whoever was there. Both now keep the entries by the wëap's index. (Since 8b0a4bc8 TS asks with `has`, and its map has no zeros either; the order is still its own.) Scenes `sub_counts` and `sub_counts_beam`; plants 562 and 563. The other maps that a joiner takes over were looked at for the same. The digest hashes a map in its own order, so for each registered
  component ours is TypeScript's at every tick; what can hide is what no digest sees, the components with a codec for the wire alone (`setWire` in snapshot_policies.ts). Of those with a map or a set, `WeaponsComponent`, the other DefaultMap that a read lets grow, is held slot by
  slot beside `WeaponsState`, a missing entry as `absent`; `ShipControlState`, `CollisionHitter` and `CollisionVulnurability` are bits; `BlastIgnoreComponent` has one entry at most. Our own lists that TS has no map for are in the table of DESIGN_BASELINE.md 6.6.
- **What of a wëap is still refused after item 3**, by name, and what TS does with it. Nothing in the local data has any of it (`derive_hulls.mjs`, `real_rooms.mjs`).

  | refused | TS | what it would take, roughly |
  |---|---|---|
  | a submunition that is a bay | `BayWeaponEntry.fire` puts a fighter in the room where the shot ended, for each child, while the room has a place for a ship: its leader and source is the shot, which is gone, it has no oütf to go back to, and `SubCount`, the firing group and the budget are stamped on the ship | large. A ship would be born in the middle of a step, in ProjectileLifespanSystem, a collision, a fuse or BeamSystem, where our fused passes count on none; it must get what a bay's fighter gets, but for a leader who never was a ship; two components of shots on a ship, in the state, the digest, baselines and joiners; the check at load goes on through the fighter's own wëaps. No new idea is needed: bays.rs makes such a ship already |
  | more than 8 kinds of wëap in one chain of submunitions | no limit, `SubCount` is a Map | small for a higher limit (`SubCounts::MAX_SUB_KINDS`): 8 bytes a kind on every shot and beam, in the state and each snapshot. Middling for none at all: the counts of long chains go to a table of their own, as `spill.rs` has for ships' lists |
  | more than 16 submunition entries of a wëap, 1024 children of an entry, 64 of a wëap from one oütf, 6 oütfs that feed one wëap | no limit but the caps of the room | small, a constant each; they keep broken data from filling the room |
  | a guidance that there is none of | no case has it, so a shot flies as an unguided one | none, only broken data |
  | a shot without a sprite sheet or frames, a beam without its animation | throws | none |

  What falls with the first two, the same for both, as every way asks `check_mounted`:

  | what has it | what is refused | shown by |
  |---|---|---|
  | a genesis ship; an armed stellar | the whole room, at load | `weapon_refusals.mjs` |
  | a düde, flët or përs that may spawn, a reinforcement or a defence fleet, a përs' gift | the whole room, at load, also if none ever comes | `weapon_refusals.mjs` |
  | a fighter of one of their bays, or a fighter's fighter | the whole room, at load | `weapon_refusals.mjs` |
  | an arriving pilot, or a fighter of their bay | the pilot's input alone; what follows that pilot falls with it | `weapon_refusals.mjs`, `drop_pilot`, `drop_follower` |
  | a mission's ship, or a fighter of its bay | the input that brings it, whole, with the mission | `weapon_refusals.mjs`, `drop_mission` |
  | an oütf bought, or a new shïp, on the ground | as the arriving pilot: the ship comes into the room when it takes off | `drop_pilot` |
  | an oütf or a shïp that an input gives a ship in flight (`outfitsDelta`, `shipChange`) | that input, whole | `drop_outfits`, `drop_ship_change` |
  | a captured ship | nothing more: it was in the room, so it was judged as it came. A mission's ship that the capture brings: the input, and the prize stays | `drop_capture`, `drop_capture_ship` |

  An oütf that is only in the data, and on nobody, refuses nothing.
- **A blast that had pulled somebody was refused in a baseline** (40ec3a5c, fixed in 239a6838): a blast of a tractor wëap gets one when it first moves a hull. Found by `load_coverage.mjs`, no drawn tick had met one.

### For the last optimisation pass

- **First: load the tables apart from the room.** One call for the game's data, one for a room or a baseline against them. The tables are most of an ordinary room's load, the first and the later ones, with and without plug-ins (`load_time.mjs`
  tells the share), and today every bundle brings all of them again. It helps at every jump and every gate, not only a joiner.
- **The ring's memory at the load.** Since step 8 of `DESIGN_DERIVE.md` (0f7c0bb2) a room pays a little more, once, spread over its first rollbacks: the snapshot ring no longer fits into the memory that the load left free, and wasm's
  memory grows while the ring first fills. One way out: get the ring's memory at the load. A joiner meets this cold ring just while it catches up: each of its first 64 snapshots goes into a slot that has never been written.
- **The load of a room in mid-play** (`load_time.mjs`). What is left of it is spread out: reading the text and giving its tree back, comparing every component with what the engine holds, taking the baseline apart. The parts that cost nothing to
  avoid are gone (676be899 to b449fe33). Rust's load alone is slower than TS's; the whole gain of a joiner is in the catching up. The first load in a fresh engine is the slowest by far, for V8 compiles then, and
  a small room loaded beforehand helps. The next step would be to read the baseline into the components without a tree in between, which is another reader for all of them.

## What blocks live use

**Every system is ported, and a room still can't be played in Rust,** because most rooms can't be loaded. Our scenes and
soaks are written by us and begin with ships that the harness placed, so they missed the most ordinary arrivals there
are. The survey (`experiment/rust-core-derive`, fb04a89c, `DESIGN_DERIVE.md` 6.4 and 6.5) recorded rooms played by the
real client and by the netcode fuzz harness, on synthetic data, and replayed them at 8bf20504.

| | Client's rooms, from their start | Fuzz harness's, from their start | TS baselines in mid-play |
|---|---|---|---|
| Replayed | 34 | 36 | 87 |
| Match TS as they are | 9 | 9 | 3 |
| Match TS with what Rust refuses or lost taken out of both | 25 | 27 | 84 |

At c39bbed2, with `-0` taken, 17 of the 34 client's rooms match as they are, and none diverges. With group 2's step 4 the same
17, and 9 of the 36 fuzz rooms; the other 17 and 27 match once what the engine says it dropped is taken out of both. `AggressionComponent`
and `SentHail` stop none any more, but each of those rooms also has one of the first two reasons below. `replay_rooms.mjs` reads the list of
dropped inputs since: a refused input is no error now.

**With group 2's step 5, all 34 of the client's rooms match as they are, and nothing is refused in them** (3,011 inputs compared
one by one). Of the fuzz rooms 10 match as they are and 26 once 65 ships are taken out: ships without `DeathAIComponent` that are
no pilots, which only the fuzz harness makes. Still never seen in a recording: a capture, a jump over several systems, a mission
refused in flight, a mission's own ship, a fighter or a captured ship that comes with its pilot, a fighter that docks.

**With `DESIGN_BASELINE.md` built, every baseline loads.** The survey with seed 1 (2026-12-28, `--baselines all`) recorded 78 rooms on synthetic data. The 35 of the client match from their start as they are, and so do all their 39 baselines. Of the
fuzz harness's 36 rooms (alike ones count once) 11 match as they are, and of its 149 baselines 71 load as they are; the others match once the ships without `DeathAIComponent` are taken out, of which none was in a client's room. Nothing
else was taken out of anything, no baseline is on a list for later, and wasm and the four rollback checks pass from all 259 starts. A capture both ways, a jump over several systems, a mission refused in flight, a mission's own ship,
fighters and captured ships that come with their pilot, and a fighter that docks have all been in it. The dialogs of escorts (release, sale, upgrade) and a lost fighter's refund were not; the scene `escort_orders_by_hail` has them.

At the first survey there was no panic, no void tick and one kind of divergence, the silent loss below. Not in it: a capture, a mission refused
in flight, a mission's own ship, a multi-jump, how escorts play, wasm, late records, rollback.

| Reason | Client's rooms | Fuzz rooms | State |
|---|---|---|---|
| `DamageAttribution` of an entrant (whoever was hit) was **lost without a word**, and the digest differed | 15 | 0 | **fixed** (group 2, step 5), as is `Boarded`, lost in the same way; scene `arrive_hit` |
| a ship of a fleet that comes by `addEntity`: escorts, hires; a mission's ship too | 13 | 27 | **fixed** (group 2, step 5), scenes `arrive_fleet`, `drop_fleet` |
| a brand-new pilot, whose legal record can be `-0` | 10 | 0 | **fixed** (4aee9862), scene `fresh_pilot` |
| a pilot who comes by a jump: the first step gives `HyperspaceArrival` | 9 | 0 | **fixed** (group 2, step 3), scene `arrive_by_jump` |
| `AggressionComponent` on a pilot, from a fight before landing | 3 | 0 | **fixed** (group 2, step 4), scene `gone_ships` |
| `SentHail` to somebody who is not in the room | 1 | 0 | **fixed** (group 2, step 4), scene `gone_ships` |
| `ReinforcementCalls` of another system (found by a repro, not by the survey) | - | - | **fixed** (group 2, step 5) |

Also blocking:

- **One refused input costs a tick**, the first item of the next section.
- The client's and the server's part: "Switch-over work in `packages/`".

**A room that nobody has stepped** (2026-12-30). A session's first input is of tick 1, on the state of tick 0. All of the above began after one step of TS, which the harness made; the engine refused the world before it, and with an armed stellar the baseline of
tick 0 too. Now it takes both, as they are: what the first step gives is absent until that step, in the digest too. The ships' part of it was there already, for ships that come in; the providers of the room's own things' clocks
and pictures too; new is that the load asks for neither, nor for the guns' state of an armed stellar. `scene_world.mjs` makes such a room of a scene with `fresh: true`, and with `natural: true` one with the traffic of `makeSystem`; FRESH=1 makes one of every scene of the last stage that
can be. `session_rooms.mjs` plays every system so, by its log alone and from the baselines of ticks 0 and 1 (`--once`: more quickly, for hundreds of systems); `many_pilots.mjs --session` does it with many pilots. Scenes `tick0_session`, `tick0_stellars`, `tick0_aboard`; plants 639 to 651.
`tiny.sh` plays eight scenes of the last stage as such rooms (FRESH_ONES), also with `--no-scenes`, and natively too goes back to tick 0 (`nova_sim rollback <bundle> <inputs> 0`). Refused as they are loaded, since the first step would stop at them or the
digest differ from TypeScript's, which makes none like them: a stellar without PlanetData, and a rock without AnimationComponent, in a genesis or a baseline.
A room says which data it was made on, by name and by a hash (`room_world.mjs`), and a replay on other data fails: `wrong_data.mjs`. Before, a room that `scene_room.mjs` made of local data was replayed on the synthetic set.

Group 2 is not done before recorded sessions of real play replay equal to TS, or stop at a refusal that is listed here.

## The final test on recorded real play (2026-12-29)

What was recorded: sessions of the real client in headless Chrome, at TypeScript's own server, on the stock data and on the data with the installed plug-ins, no patches (`real_sessions.mjs`; how to do it again: `CHECKING.md`, "Real play").
What is counted, is counted from the logs. Counts, recordings and names stay on the machine they were made on.

**Recorded, on both sets of data unless it says otherwise:** a jump over several systems at once; a ship captured as an escort, and one captured and moved over to; a mission taken in flight, aboard and over the radio; one refused (plug-ins alone: with the stock data no mission that is offered in
flight does anything when it is refused, so the client sends nothing); a mission's own ships; the room's speed, alone and by the vote of two; gates and wormholes, with escorts and with a second pilot; tribute, bribes and mercy; an escort sold, upgraded, released; every order to escorts and
fighters, their jumps and landings with their pilot, some lost in fights, fighters launched and docked. Two pilots in many of the rooms, one of them behind a slow line that stalls, so records came late, those of the rare kinds too.

**How it was tested:** `real_test.mjs`, over each of these rooms and over the older ones of the synthetic data: from the start, from four baselines, from one tick before and after each rare event and from the tick at which its record came late (at most four of a kind in a room). From each start: every tick's digest and every input
against TypeScript, wasm against native, four ways of rolling back, and the display of every frame against TypeScript's encoder.

**Result: everything matches, from every start and in every check. Nothing was refused, no input was lost, nothing had to be taken out of a room, and TypeScript itself gives every digest that its server recorded.** No Rust was changed for it.

**Not reached:** a stellar whose defence fleet is beaten. Fleets were called out and some of their ships destroyed, but the pilot lost or was disabled each time; the one stellar that gave in had no fleet. Scenes have the defeat. And a passage into a gate, as the server sees it, is in no log: the client has left the room before; what is
counted are the arrivals. The last second of a room that its last pilot leaves is in no recording either, for the server has not come to it.

**States that were prepared,** always for a new pilot of the script's own and in the client's own save: the system it begins in, hull, outfits, money and which systems its map knows; a combat rating (offers over the radio, tribute); control bits of a story it did not play (the refusal); a rank with the
gates' owner (without one they let nobody through); a bad legal record in one system (bribes); the legal record cleared after captures, and a pilot moved with their escorts to the next place by the save. The page's Caps Lock lamp is answered by the script, for a headless browser has none. All else is keys, dialogs and the star map.

### Finds of the last round

- **A peer called `sim`** (`scenes/fighter_sim_peer.json`, `sim_peer_fleet.json`; plants 596 to 600). A fighter whose carrier is nobody's has the owner 'sim' (`bay_plugin.ts`, `fire`), a word that TS compares with the names of
  peers. So a peer of that name owns all these fighters: they may remove or replace them, a hail of them is not refused as another's, and they lose their owner when that peer leaves. Rust kept the two apart; now
  `player_escorts::owned_by` answers for all these places, and the key of an escort's copies goes by the same word. (That last one has a unit test and no scene.)
  In the same way `removePeer` of a peer called `server` takes the owner off the stellars. The server gives UUIDs as names, so no client brings this about.
- **The same peer captures such a fighter**: who was there has the owner written down, a joiner has none (`captured_by`, `player_escorts::load_genesis`). Every reader answers the same for both, and so does the digest; `plain_state.mjs` names it
  (`DESIGN_BASELINE.md` 6.6). Engine unchanged.
- **Two shapes with an edge of 1e-12 px** (`collision_diff.mjs --shapes`, seed 9818, case 23596): a known difference that no data can bring, `NO_PANIC.md`, "An edge too short to have a side". Engine unchanged; the test draws no such edge any more, and
  `short_edge.mjs` keeps the case.
- **A refusal of Rust's alone was let pass by `many_check.mjs`**, whatever its reason. Now it fails, or is on a list and counted (`NO_PANIC.md`, "What the engine refuses alone, and who looks"; plant 619). The random rooms looked at again had six reasons, all named there, and what fell with such a ship; 60 rooms of what real clients send had none.
- **`many_check.mjs` printed what `nova_sim derive` found and let it pass.** Now it fails. What had been found there was the comparison's, since before the oracle moved: TS's half of it is a step on, and the comparison did not know all
  that a step does. A ship on its way out begins a jump in it and brakes; a fighter called home has its hurt hull after it (and the whole room went uncompared for that); an ion charge has lost a step's worth. It takes the engine's own functions
  for these now, `derive_check.rs`. That such ships are the same in a room, at every tick: scene `arrive_mid_burn`, plant 636.
- **Half a character at the end of a captured ship's name**: a known difference, `NO_PANIC.md`, "Text that is no value".

- **The rocks near a fuse** (`ProxRocks::build`, combat.rs) were looked for as far as the longest fuse of all wëaps in the data goes. With the whole game's tables that can be far more than any shot in the room has, and every rock
  was put to the exact test for nearly every shot: the same result, slower. The bound is now that of the shots in the room. Scene `long_fuse` (long fuses that come by a submunition and by a record, beside short ones), plant 601.
  Counted against a plain walk by a build of its own: `ts_harness/near_check.mjs`. TS has no such bound: it asks with each shot's own reach.
  Few scenes ask at all, so `ts_harness/near_rooms.mjs` makes random rooms for it: up to 256 rocks that break into others, fuses from 4 to 9000 px in one room, shots over the world's edge, long fuses that come by a gun, a submunition
  or a record. Each is played straight and with rollbacks, against TS's digest at every tenth tick. Plants 601 and 602 (the bound of the tick before) must fall there.
  Seeds 1 to 600: 5,792,010 questions, 1,696,896 rocks in reach (17,865 in the first play over the edge), no difference, and in TS's state each time. 601 falls at all 600, 602 at 535.

## Notes on `experiment/rust-core-first-run`, for its merge

- **A known fault of ac3e1b26, repaired here in 578ae781d.** With the bridge, the display is told of a mission's ship while it is still in hyperspace (`PendingMissionJump`), so a renderer would draw it at the origin, list it and beep for it. TS tells it on the tick on which it arrives. The simulation is right:
  state, digest and rollback are the same with and without the repair, and a build without the bridge has nothing of it. No renderer is wired yet, so no player has met it. Test `a_ship_in_hyperspace_is_told_when_it_arrives` (crates/bridge), plant 594.
- **Closed:** whether the first load of a room became slower on this branch. Measured by itself, each load in a new process, against ac3e1b26: no slower.
- **Answered:** a warm-up room (one rollback of the full depth) takes away nearly all of what the rollbacks that fill an empty ring cost, and nothing of the later ones, whose slots grow either way. Nothing more is looked for.

## Before this branch may go to main

- **A refused input costs that input alone**, and the step lists what it dropped (`NO_PANIC.md`, "What a refusal depends on"). What the
  relay and the client have to do with that list is under "Switch-over work"; the rule for a fleet whose pilot was refused
  is `DESIGN_DERIVE.md` 6.2.
- **One squashed commit, never its history.** Some old commits hold counts and timings taken from the
  installed game data (one in its message). The files are clean now, the history is not, and it is not
  being rewritten. So no merge, rebase or cherry-pick of these commits into main: one new commit of the
  final tree, whose contents and message pass `check_outgoing.mjs`.
- **Before every push,** to any branch: `node rust/check_outgoing.mjs`, then read your own diff. What
  comes from installed game data goes in the git-ignored `rust/out/` only.

## Switch-over work in `packages/`

What the client and the server need before Rust may run a room. **Nothing of it is done here:** this branch does not touch
`packages/`. Lines are of the older main `3d226d0c`, under `packages/nova/src/`. Why: `DESIGN_CAPS.md` 5.3 to 5.5.

| What | Where |
|---|---|
| `inputRefused` gets the input's **position in the record**, and the refused ship it fell with, if any | the message `communication/rollback_protocol.ts:2313`, its codec `:2475`, `PROTOCOL_VERSION` `:1992`; `InputRefusal` and `reportRefusal`, `communication/simulation_input.ts:562`, `:590`; `communication/rollback_relay.ts:1239` |
| **every** dropped input is reported, not only ships: the archive takes the engine's list | `communication/room_archive.ts:379`, `:391`; the key that tells two refusals of a tick apart (`:399`) needs the position. In TS an input that throws is only logged: `simulation_input.ts:681` |
| the client itself hears of a refusal; today it ends in the host | `handleRefusal`, `communication/simulation_bridge_host.ts:2623`; its last case (`:2642`) does nothing |
| a refused **escort** goes back on the roster, as one whose `addEntity` failed | that path: `client/fleet_insertion.ts:55`, `:316`, `:440`; `client/system_entry.ts:994`, `client/docking.ts:437`, `:590`. It ends when `addEntity` has been *sent* (`simulation_bridge_host.ts:3055`), before the room has judged it |
| a hire that was refused is kept with what was paid for it | `client/system_entry.ts:970`, `:984`, `client/docking.ts:471` (`restorePendingHires`) |
| a refused **pilot's ship** goes back to where it came from, with its whole fleet; its old room has let it go already | the removals: `client/docking.ts:304`, `:519`, `client/flying_escorts.ts:75`; the arrivals: `client/docking.ts:402`, `:573`, `client/system_entry.ts:963` |
| a refused **set string** is said and given up, or it is sent every 3 s for ever and those behind it wait | `display/stellar_set_string_plugin.ts:36`, `:62`; `display/mission_set_string_plugin.ts:43`, `:72` |
| a lost fighter's round is owed until its carrier is in, not only sent | `refundLostFighters`, `client/fleet_ledger.ts:937` |
| whoever hands the records to the engine writes an infinite number as **`1e400`** (`-1e400`), never `null`, which is what `JSON.stringify` makes of it: `null` is another input. The engine then drops the input, as every peer does | new: where the client and the archive turn decoded records into the text for `load_inputs`; Avro brings such a double across as it is |
| `ShipControl`, the mark of a peer's own ship, is taken off before a ship goes to the engine **also without a room**: a hull that was bought or that a mission gave has it, and the engine refuses it by name | `communication/simulation_bridge_host.ts:3062` does so only with a communicator |
| `forget_unused` is called for a snapshot only when **the relay takes no more records for any tick before it**. A record that comes for one after all is never applied here, and the engine does not say so | new: the client's loop. The relay says it: `settledTick`, `communication/rollback_relay.ts:63`; the snapshot must be of no later than the state after that tick, and what the relay sent before saying so must be in the log |
| the engine's module is **compiled once** by the page and posted to its workers, and better the worker **stays** from system to system: today each system entered gets a new one, which would compile, load the tables and run cold code again. What each way is worth: `DESIGN_FIRST_RUN.md`, `ts_harness/first_run.mjs` (not measured yet) | `makeSimulation`, `client/system_entry.ts` |
| **for Matthew to decide:** whether a small synthetic room is shipped with the module and played before the first real one, so that V8 has compiled the engine by then. Its size and its gain, and whether a much smaller made-up room does the same: to be measured (`DESIGN_FIRST_RUN.md`, step 3) | new: the simulation's worker |

## What the bridge does not send yet

For whoever wires in a renderer. `crates/bridge` sends every registered component but these 49 (`NOT_BRIDGED_YET` there, `LEFT_OUT` in `ts_harness/display.mjs`), and 4 of the 41 registered events. TS sends
them all. Who reads them was looked up by name in `packages/nova/src` at this branch's tree, in the systems, queries and helpers of every plugin that the display's world gets (`display/display_plugin.ts`) and in `client/`, `spaceport/` and the files
beside them, through as many helpers as it takes; not by running the client.

**No reader in a panel does not mean that it can be left out.** The client takes whole entities out of the display's world: the save is written from the player's entity there (`client/player_save.ts`), a landing keeps
that entity as the docked ship and gives it back at lift-off (`client/docking.ts`, `onLand`), the escorts that go along are encoded from there (`client/flying_escorts.ts`, `client/fleet_ledger.ts`), and a change of hull copies the lists
`PLAYER_STATE_COMPONENTS` and `FLIGHT_STATE_COMPONENTS` (`nova_plugin/missions/mission_ship_change.ts`). What was never told is lost there: credits, missions, ranks, records, control bits, stored ships, whose an escort is.
The two ways to bring it are compared below the lists.

**Whoever wires it begins with the first two tables:** there a reader ends in an input to the simulation. Without the component the client sends another input than it does today, or none, so play itself changes and not only the picture.

**15 whose reader sends by itself**, without the player doing anything:

| Component | What is sent | Who else reads it |
|---|---|---|
| `PendingStellarSetStrings` | `stellarSetString`: a stellar's OnDominate or OnRelease that is owed (`display/stellar_set_string_plugin.ts`, each step). Without it none is ever paid | the save |
| `Missions` | `missionSetString`, an OnShipDone or OnFailure that is owed (`display/mission_set_string_plugin.ts`), and `abortMission`, an auto-abort that is due (`display/mission_info_plugin.ts`) | radar, cargo panel, docked bar, maps, mission info, hail dialog, gate animation, status messages, landed screens |
| `ControlBitsComponent` | `nebulaExplored`: a nebula's OnExplore, tested on each arrival and lift-off (`display/starmap_plugin.ts`). And as the next row | maps, mission info, offers and done, bomb display, hail dialog, landed screens |
| `Credits`, `GameDate`, `ActiveRanksComponent`, `AggressionSuppressGovtsComponent`, `SystemLegalRecords`, `CombatRating` | what is IN every record of a set string, an accept, a refusal, an abort and a capture: the string is run on a copy of the pilot, and the difference is sent (`detachPlayerState`, `spaceport/ship_mission_accept.ts`). From an empty pilot it comes out wrong | `Credits`: HUD, docked bar, hail dialog. `GameDate`: maps, hail dialog, missions. `ActiveRanksComponent`: radar, maps, hail dialog, bomb display. `AggressionSuppressGovtsComponent`, `SystemLegalRecords`: radar, target corners, the beep for a hostile ship, hail dialog; the second also maps and gate animation. `CombatRating`: hail dialog, player info. All: landed screens |
| `PlayerEscort` | `removeEntity` of the escorts that go through a gate with the pilot, and `addEntity` where they come out (`client/flying_escorts.ts`); `addEntity` of one that was lost and `refundFighter` (`client/fleet_ledger.ts`) | escort, cargo and target panels, boarding dialog (the cap), gate animation, hail dialog, ship's sprite, landed escorts and deals |
| `MissionShipComponent`, `ControlledBy` | the same: a mission's ship and a pilot's are no escorts, and are left out by these | target and escort panels, radar, target corners, voices, hail dialog, messages, mission done; `ControlledBy` also whose ship is whose: autopilot, tap targeting, boarding, gate animation, a ship lost in transit |
| `EscortIdentity` | the same: whether an escort that went missing still flies under another name. Without it the lost copy is brought in beside it | the save |
| `GateArrival` | `addEntity` of the escorts, which waits until the pilot has come out of the gate (`spaceport/landed_escorts.ts`, `carriedBatchSettled`) | transit, system entry |
| `WormholeWindow` | which system the pilot enters next, if the event of the transit was lost (`client/lost_transfer.ts`) | - |

**12 that decide what a press sends**, or whether it can be made:

| Component | What hangs on it | Who else reads it |
|---|---|---|
| `Boarding` | `captureShip`, and the plunder and capture dialog with all its buttons | mission done |
| `ShipOfferSpentComponent` | whether a ship still offers its mission: without it the same one can be taken again | - |
| `AggressionComponent`, `ContrabandScanned` | whether a ship offers one (`shipOfferGates`) | radar, target corners, the beep for a hostile ship, hail dialog |
| `CronStates` | the same, by what a running crön contributes (`computePlayerContribute`) | landed: news, outfitter, missions |
| `JumpRouteComponent` | `setPlayerJumpRoute`: the map begins from the route there is and sends the whole again on Done | HUD, minimap, sounds, what is loaded ahead |
| `Autopilot` | whether `AutopilotClient` sends that it stops | docking takes it off |
| `DominatedStellars` | whether the hail dialog's button demands or releases | radar, maps, gate animation, player info |
| `StellarBribes`, `StellarHaggle`, `SystemVisit` | whether a stellar takes a bribe, and at what price | `StellarBribes`: radar, maps, gate animation |
| `FuelHaggle` | the price of fuel in the hail dialog | - |

**6 that only show something in flight:**

| Component | Who reads it |
|---|---|
| `ActiveSecondaryWeapon` | HUD, the weapon's panel |
| `PlayerNames` | status messages, set strings, mission offers, player info, landed screens |
| `SentHail` | status messages |
| `FoldState`, `ShipPaint` | the ship's sprite: folding, colour |
| `NoRespawn` | the player's death (`endsGameOnDeath`): the game ends at the title. No input, but the pilot leaves the room |

**16 that nobody reads in flight.** They are in the ship that is taken out at a landing and comes back by `addEntity` at the lift-off, so what was never told is lost to the simulation there as well:

| Component | Who reads it |
|---|---|
| `StoredShips` | landed: storage; the save |
| `EscortPayroll` | landed: wages |
| `PendingMissionNotices` | landed: missions; the save |
| `PendingAutoAbortShips` | landed: missions; the client's ledger, at the lift-off; the save |
| `ReinforcementCalls` | the save |
| `BombFuses` | docking only takes it off (`clearBombFuses`) |
| `EscortLanding`, `TurretAim`, `StrictPlay`, `CarriedClock` | nobody reads them; the client sets them or takes them off |
| `PendingMissionJump` | TS's encoder: a ship that has it is not told at all. The bridge does the same, so nothing is missing |
| `HyperspaceArrival`, `RoomSpeed`, `TractorShot`, `MercyHaggle`, `EscortOrders` | no reader found |

**Five of these names, components and events, no synthetic scene shows in a frame.** For four of them none can (`NEVER_TOLD`, `ts_harness/display.mjs`, with the reasons; `met.mjs` fails if one is told after all): `GateArrival`, `PendingMissionJump`, `ControlEvent`, `ControlState`.
What the first two do is compared in the state and digest of `player_arrive`, `travel_gate` and `mission_jump_in`. The fifth, `SoundEvent`, needs a wëap with a sound, and the synthetic data have none: whoever taps it gives one a sound by a scene's `patches`.

Events that are tapped: `ZeroArmorEvent`, `DeathEvent`, `ProjectileExplodeEvent`, `ProjectileCollision`. The 37 that are not (`NOT_TAPPED`, `ts_harness/display.mjs`; `check.mjs` counts them, and `met.mjs` says which no scene has):

| Events | Who hears them |
|---|---|
| `LandEvent`, `FinishJumpEvent`, `GateTransitEvent`, `MissionSystemMoveEvent` | **they end in inputs:** the client (`client/game_session.ts`) takes the pilot out of the room and into the next. Without them no pilot lands or leaves. `FinishJumpEvent` also the fade and the star map. All but the first carry the whole ship |
| `EscortJumpEvent`, `EscortLandedEvent` | **they end in inputs:** the client's fleet, which goes in again with the pilot. Each carries a whole ship |
| `FighterDockedEvent`, `FightersAbandonedEvent` | **they end in inputs:** the client's ledger. A fighter that goes without one of them (or `DeathEvent`, which is tapped) counts as lost, and `refundFighter` gives its bay a round that it has already, or that is not owed |
| `SoundEvent`, `PlayerSoundEvent` | sounds |
| `AsteroidBreakEvent` | asteroids, particles |
| `BombExplodedEvent` | bomb display |
| `CargoJettisonedEvent` | cargo boxes |
| `ContrabandScanEvent` (the scan's), `BoardingBlockedEvent`, `BoardingRepelledEvent`, `PlunderSelfDestructEvent`, `PlayerPlunderedEvent`, `BoardGrantEvent`, `CaptureAssignedEvent`, `BayCaptureEvent`, `EscortRepairedEvent`, `ShipDisabledEvent`, `ShipRepairedEvent`, `AssistCompleteEvent`, `RescueBoardedEvent`, `MissionCargoRetrievedEvent`, `FightersRecalledAtJumpEvent`, `DistressCallEvent`, `StellarDominatedEvent`, `ReinforcementArrivalEvent` | status messages |
| `LandingRequestEvent`, `LandingClearedEvent`, `LandingBlockedEvent` | status messages; the first two also UI sounds |
| `ControlEvent` | the display's world, where the client itself emits it |
| `ChangeSecondaryEvent`, `ControlState` | nobody hears the simulation's |

**The display's strings.** Each text is told once, and then by its number, so a display must keep them all, and the table only grows. After each `forget_unused` that freed something the texts in use are told again under new numbers: `caps_visitors`, where pilots come and
go all the time, told 41,431 in 4,740 ticks (review 15), most scenes some hundred; when it is called every tick, 126,000. A pilot who comes and goes costs one to five such rounds of some hundred texts, so with a pilot a minute
2,097,152 (`STRINGS`, crates/bridge) are more than ten hours in one room away; with four pilots a second and a call every tick it is some 20 minutes. Before that `bridge_encode` gives 0 with the reason in `last_str`; the display could not tell two uuids apart past it. **Whoever wires it starts the display over before that:** `bridge_reset`
and a new decoder, for instance at each system entered, or when the decoder has 100,000. The next message then holds everything, so what the display's world has must be replaced and not added to. The events of frames that were refused are gone with `bridge_reset` (an explosion or a sound is missing once), one more reason to do it before.

### Two ways to bring the rest: for Matthew to decide

(a) everything is sent, as TS does; (b) the client asks the engine for a whole entity when it needs one. **All figures here are estimates** from the message's format (about 12 bytes for a number or a text, about as
much for a record's head) and from the figures of `bench/README.md`, "Bridge", which are of 2026-12-24. None was measured. The events have to be tapped either way.

| | (a) everything is sent | (b) the client asks for a whole entity |
|---|---|---|
| What it covers | all 49 | not all: the 33 of the first three tables are read in flight, most of them each step. Those have to be sent as in (a), or their readers changed to ask as well. Asking saves the other 16 |
| Bytes a frame | none while nothing changes. Under 100 bytes a ship for the three that change each tick for a while (`Autopilot` when it lands, `BombFuses` while they burn, `FoldState` while a ship folds). The long lists go whole when one entry changes: control bits, legal records (12 to 20 bytes an entry), missions (perhaps 0.5 to 2 KB each), so a few KB in the frame of a kill or of a mission's step. Beside 21 KiB a frame for 110 ships | those of the 33, so nearly the same: the long lists are among them. None for the other 16 |
| First frame of a system | perhaps 5 to 20 KB more for a pilot with a long game behind them, some 300 bytes for an escort | the same for the 33 |
| Encoder's time a frame | four more groups of state to compare for each entity (pilot, fleet, mission, reputation); a ship without a pilot has nearly none of them. Perhaps a tenth more: 1 to 3 µs of 26 µs (copy and sending included) at 110 ships; more with many pilots | nearly the same, for the same four groups hold the 33. Asked: some tens of µs an entity, at that moment only |
| In the engine | groups and masks in `crates/bridge` for state whose encoders are there already (the digest's) | that for the 33, and a new export that gives one entity whole. It can be the bridge's own message for one new entity, which the decoder reads already |
| In the client | nothing: it gets what it gets today | an asynchronous step at each of these moments, and a new call of the worker |

The moments of (b), as the client is today:

- **save:** `saveNow` is synchronous. The one every 10 s can wait for an answer; the one when the page is hidden or closed (`pagehide`, `visibilitychange`) cannot, and would write the last copy that was asked for, up to 10 s old, unless
  copies are asked for more often. A save also needs every escort in flight, so several entities at once.
- **landing:** `onLand` takes the ship, changes the client's state and saves in one step. With an answer to wait for, there is a time between, in which the ship is still in the room and may change.
- **lift-off and a change of hull on the ground:** nothing is asked; both work on the ship that was taken at the landing, so they need only that it was whole then.
- **escorts going along** from a dock or a gate: asked for before they are removed; that function is asynchronous already (`carryFlyingEscorts`).
- **a jump, a transit, a mission's move:** nothing is asked; those events carry the whole entity, so whoever taps them has to encode one, in (a) as in (b).
- **an escort that vanished** (`noteRemoved`): it is gone from the engine by the time the client hears of it. The client writes it down from its own copy, which under (b) is not whole.

The answer to a question waits behind whatever the worker is doing, a rollback for one, and is of a later tick than the frame on the screen.

## Next

Wave 1 done: snapshot memory and state layout, thin AI slice plus its gate
benchmark, the whole-state hash, the remaining parser types.

Wave 2 done (hulls f153bbc5, groups 36eabe0e, travel 48370330, combat2
e1c04956, ship f8946d8a, Chrome harness fix 496e4e98), benchmarked per merge
(`bench/wave2_2026-12-23/`) and reported to the hub; waiting for a go.

Performance pass: snap (5.5) and step (5.5) merged; the Opus 5.6 pass
(experiment/rust-core-perf56) runs from f66a41e6. Then the full Chrome benchmark and the
perf report to the hub (full-AI agent split + speedup projection, stating the TS commit
each speedup was measured against: a TS rollback speed-up, perf/ts-rollback, may land on main).

Oracle move 2113c173 → 743cb475 (main; the #479 fix and the faster TS rollback, with state,
hashes, wire and schema unchanged): done, and #479 ported (experiment/rust-core-cap479, merge
log above). Measure speedups against that TS from here on. (Parity traces all six
WeaponLocalState fields directly every tick, so it does not rely on the digest, which skips
WeaponsComponent.)

Wave 3 (hub go 2026-12-24; rules ~/.config/novajs-hub/RUST_CORE_WAVE3.md), three Opus 5.6
tracks from 66516591: A full NPC AI (experiment/rust-core-ai2), B escorts and fighter bays
(experiment/rust-core-escorts), C encounters and world objects (experiment/rust-core-encounters).

At the end of wave 3, in this order (hub, 2026-12-24):
0. Done: the oracle is main a79a08c7 (#481), `reassignCapturedWing` is ported and its panic is gone
   (scene `escort_capture`: missiles and a submunition in flight, followers regroup).
1. Done: `ai_soak.mjs --dense` takes the combat options, `--outfits` and `--refusals` within
   MAX_WEAPONS and MAX_OUTFITS; 9 seeds at 50x900 and 3 at 110x600 pass with everything on. It found
   one Rust bug: a disabled bay fighter of a stellar's defence fleet was charged to its attacker
   (`credit.rs` still assumed StellarDefender refused; scene `bay_defenders`).
2. The real fight loads (wave 4's track R); `bench/real_bench.sh` measures it locally (never committed) with the same
   per-system split, so the next pass is tuned on that profile too.
3. **Done (229b1182).** Opus 5.6 dense performance pass, starting with point-defense target choice and WeaponsSystem;
   it soaks the new dense combinations. Not before the wave ends.
Then the wave-3 report (rollback and resim, sparse and dense, TS commit).

Wave 4 (hub go 2026-12-24 at 54568eb1; rules ~/.config/novajs-hub/RUST_CORE_WAVE4.md; oracle stays
6ea1ade8), Opus 5.6 tracks from 54568eb1:
- R real fight (experiment/rust-core-real): lift the refusals that block the unmodified real fight
  (inertialess formation steering, lost_leader, nearest-target submunitions, jamming and seekers,
  tractor beams), plus a local-only Chrome tool. Then the coordinator measures the unmodified real
  110-ship fight, K=8 and K=60, rollback and resim (local only) and reports to the hub.
- P player ship and travel (experiment/rust-core-player): phase 1 the player foundation (scene and
  input format, controls, player weapons), merged before E and M build on it; phase 2 the rest.
- E player escorts (after P phase 1).
- M missions, reputation, NCB, economy: the sim side; seams to landed screens listed.
- X bridge-cost prototype (measurement inside rust/ only).
Wave end, oracle move (hub 2026-12-24; **ports done**, see the merge log): after P, M, RP are merged, move once to main **636ebbb2** (84080057 plus the cancelled-multi-jump fix: JumpDisableCancelSystem gives back [...via, to]; player_jump.json player6 keeps [129,131,129]):
  port 0868de9c's behaviour (#482 only the selected secondary fires, #483 queued events get the
  tick's time, #484 a hull needs MovementState so a ship in hyperspace can't be hit); the rest is
  TS speed only (npc_sides.ts, PD missiles by target, reused lists). Add a scene where a ship without
  MovementState (PendingMissionJump) neither defends allies nor witnesses piracy but counts in fleet
  followers and reinforcement odds (true at 6ea1ade8 too). Rerun the unmodified real fights against
  both 6ea1ade8 and 636ebbb2 and report both.
Wave end: all 170 systems accounted for (ported / not simulation, why / refused), then an Opus 5.6
performance pass on the complete simulation; tell the hub before Neon.

## Full-world systems (170; [x] = ported)

From `makeSystem(..., 'worker', {npcs:false})` in full mode, in its order.
- [x] ApplyHeldControlEventsSystem (player)
- [x] AttemptLandingSystem (player)
- [x] AutopilotEndSystem (player)
- [x] DamageSystem
- [x] EscortDepartJump (player escorts)
- [x] EscortFollowJump (player escorts)
- [x] EscortLandOrder (player escorts)
- [x] EscortFollowGate (player escorts)
- [x] ExplodingClearedSystem
- [x] AttributionResetSystem (ai2)
- [x] HoldControlReleasesSystem (player)
- [x] JumpFromSystem (player)
- [x] KnockbackSystem
- [x] DamageAttributionSystem (ai2)
- [x] CloakDecloakOnHitSystem
- [x] AggressionDamageSystem (player)
- [x] MissionPlayerPlunderedSystem (missions)
- [x] MissionShipDeathSystem (missions)
- [x] MissionPlayerDeathSystem (missions)
- [x] MissionSystemMove (missions)
- [x] NpcAggressionSystem
- [x] AsteroidDamageSystem
- [x] NpcHulkCapturedSystem (ai2; a hulk with followers refused)
- [x] ProjectileBlastSystem
- [x] ProjectileCollisionSystem
- [x] BeamCollisionSystem
- [x] ProjectileExplodeSystem
- [x] ReinforcementAttackCallSystem
- [x] ReinforcementCallSystem
- [x] ReturnToQueue (not simulation: object pooling, `core/return_to_queue_plugin.ts`; no Rust counterpart)
- [x] SelectStellarSystem (player)
- [x] ControlPlayerWeapons (player)
- [x] DebugCheatSystem (player)
- [x] CloakControlSystem (player)
- [x] ChooseTarget (player)
- [x] EscortCommandInput (player escorts)
- [x] SelfDestructSystem (player)
- [x] BoardingGateSystem (player)
- [x] BoardingActionSystem (player)
- [x] ShipExplosionBlastSystem
- [x] PlayerDeathSystem (player)
- [x] FleetCargoEscortDeathSystem (player escorts)
- [x] DeathAISystem
- [x] ShipZeroArmorSystem
- [x] ProjectileDeathSystem
- [x] KillCreditSystem (ai2)
- [x] TargetRemovedSystem
- [x] time
- [x] CollectableEscortAI
- [x] BlastCollisionSystem
- [x] CreateTimeProvider
- [x] GateDepartureSystem (player)
- [x] BoardingLandingResetSystem (player)
- [x] AutopilotLandedSystem (player)
- [x] ScoopSystem (non-player ships)
- [x] ShipCollisionInteractionProvider
- [x] ShipDataProvider
- [x] ShipAnimationProvider
- [x] ShipOutfitsProvider
- [x] ShipPhysicsProvider
- [x] ShipMovementPhysicsProvider
- [x] ShipShieldProvider
- [x] ShipArmorProvider
- [x] ShipFuelProvider
- [x] ShipIonizationProvider
- [x] ShipIonizationColorProvider
- [x] ShipMovementStateProvider
- [x] ShipTaretComponentProvider
- [x] ProjectileAnimationProvider
- [x] ExplosionAnimationProvider
- [x] PlanetTargetProvider (travel)
- [x] PlanetAnimationProvider (travel)
- [x] PlanetDataProvider (travel)
- [x] ExplodingFinishedSystem
- [x] WeaponsComponentProvider
- [x] ShipPointDefenseVulnerability
- [x] ProjectileLifespanSystem
- [x] ActiveSecondaryProvider
- [x] FoldStateProvider (player)
- [x] FoldAdvanceSystem (player)
- [x] StellarFireControlSystem (ai2)
- [x] WeaponsSystem
- [x] OutfitWeaponProvider
- [x] DisableCreditSystem
- [x] JammingProvider
- [x] MissileJammingSystem
- [x] ProjectileGuidanceSystem
- [x] HitboxProvider
- [x] ShieldRecharge
- [x] ArmorRecharge
- [x] FuelRecharge
- [x] CloakProvider
- [x] CloakScannerProvider
- [x] CloakDrainSystem
- [x] IffProvider
- [x] AggressionSweepSystem (player)
- [x] TargetIndexProvider (ai2; unregistered UI index, not held)
- [x] DropCloakedTarget
- [x] DropExplodingTarget
- [x] BeamResetSystem
- [x] ReturnToBase
- [x] ReturnVulnerability
- [x] OrphanedPlayerFighter (player escorts)
- [x] OrphanedBayFighterAI
- [x] EscortCommandPropagation
- [x] JumpRouteReconcileSystem (player)
- [x] PlayerJumpControl (player)
- [x] JumpRouteProvider (player)
- [x] GateArrivalSystem (player)
- [x] ChooseRandomTarget (ai2)
- [x] FollowAndShootAI (ai2)
- [x] ShootAllWeaponsAI (ai2)
- [x] NpcDecisionSystem
- [x] NpcSteeringSystem
- [x] NpcWingCommand
- [x] OutOfAmmoFighter
- [x] ReturnHomeSuperseded
- [x] EscortCommandBehavior
- [x] NpcPlunderBoardSystem (ai2)
- [x] ContrabandScanSystem (ai2; NPC part)
- [x] NpcFireControlSystem
- [x] AssistBehaviorSystem (ai2)
- [x] NpcRespawnSystem (travel; fleets without escorts, përs and spawn bits in encounters)
- [x] ReinforcementArrivalSystem
- [x] DefenseFleetSystem
- [x] MissionShipTrackSystem (missions)
- [x] MissionShipDepartureSystem (missions)
- [x] MissionShipCleanupSystem (missions)
- [x] MissionPlayerDisabledSystem (missions)
- [x] MarkPlayerEscorts (player escorts)
- [x] EscortPayroll (player escorts)
- [x] EscortIdentity (player escorts)
- [x] FighterJumpRecall (player escorts)
- [x] EscortFollowJumpBegin (player escorts)
- [x] EscortReattach (player escorts)
- [x] FormationSystem
- [x] EscortLanding (player escorts)
- [x] IonizedSystem
- [x] IonizationRecharge
- [x] RepairProvider
- [x] ShipDisableSystem
- [x] JumpDisableCancelSystem (travel)
- [x] BlastEndSystem
- [x] ShipCargoProvider
- [x] AsteroidMotionSystem
- [x] DebrisMotionSystem
- [x] AsteroidRespawnSystem
- [x] AutopilotSystem (player)
- [x] ControlPlayerShip (player)
- [x] JumpSequenceSystem (travel; NPC vanish path only)
- [x] EffectiveMovementPhysics (travel; no afterburner, ionization or hyperspace arrival; ship: live ShipPhysics)
- [x] NpcAfterburnerSystem (ai2)
- [x] GravitySystem (travel)
- [x] FormationCarrySystem
- [x] BayLaunchBrakeSystem
- [x] DisabledMovementSystem
- [x] movement
- [x] BayDockRange
- [x] StellarAutoClearanceSystem (ai2; no-op without pilots)
- [x] BeamSystem
- [x] ProjectileHurtboxProvider
- [x] UpdateHitboxHullSystem
- [x] UpdateHurtboxHullSystem
- [x] CollisionSystem
- [x] ProjectileProximityFuseSystem
- [x] BeamDamageSystem
- [x] SetControlledShipSystem (player; writes peer-local state only)
- [x] ShieldFlashEndSystem
- [x] JunkUpkeepSystem (player)
- [x] BombSystem (player)
