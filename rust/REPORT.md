# A second engine for NovaJS, in Rust: what there is and what to decide

*30 December 2026. Figures here are of made-up test fights only; those of real rooms are in the local version, `out/REPORT_LOCAL.md`, on the machine they were measured on.*

## In short

- **What there is.** The *engine* is the part of NovaJS that computes the game: everything but pictures, sound and landed screens. It is written in TypeScript. A second one, in Rust, now does the same in the browser. Nothing uses it yet.
- **How much faster.** When a key press arrives late, the game goes back and computes the time since then again (a *rollback*). For one second, 60 steps, of two made-up fights of 110 ships, Rust is 12 and 13 times as fast as TypeScript. In ordinary rooms it gains too, with plug-ins clearly less. The first load of a system is slower in Rust.
- **What a player would notice.** These are engine times, without drawing. In an ordinary room with plug-ins, only the first load, which is longer: once if the client keeps the engine, at every jump if it starts afresh as today (question 7). In a made-up fight of 110 ships, a key that arrives 8 steps late (0.13 s) costs TypeScript 1 to 1.4 frames, which can show as a hitch, and Rust under a tenth of one; a full second late costs 5 to 9 frames against about a half. In an ordinary stock room TypeScript takes over a frame only when a key is very late.
- **How sure we are that it plays the same.** From the same start, with the same key presses, both engines had the same state to the last bit after every step, in every planned test, recorded sessions of the real client included. The last testers' ten finds are repaired but for half a character in a name (section 3).
- **What it can't do.** It can't be switched on yet: screen, client and server need changes (section 4). A few kinds of weapon are refused; no file installed here has them.
- **Yours to decide.** Whether it goes to main, whether the game switches to it, and more (section 5).

## 1. What was ported, and what "the same" means

Rust has all 170 parts of the TypeScript engine but one, which only recycles used-up shots. It also reads the game files and lets pilots join a running game.

After every step (60 a second) both reduce their whole state to one number, and these must match. TypeScript is right by definition, faults included.

| Test | Extent | Result |
|---|---|---|
| Made-up scenes, each for one behaviour | 321 | the same |
| The last testers' random rooms, many with random game data | some 8,000 | the same, after the repairs |
| Rooms of 3 to 8 pilots, key presses overlapping and late, odd values | 736 rooms, 386,000 steps, 153,000 rollbacks | the same, after the repairs |
| Such rooms, in which messages name any object | 1,500 rooms, 759,000 steps, 322,000 rollbacks | the same, after the repairs |
| Eight long rooms, four with many pilots | 30 minutes to nearly three hours of play each | the same |
| Every weapon of the game and its plug-ins, fired | counts are in the local version | the same |
| Recorded rooms, made-up data | 69 rooms, 498,605 steps | the same, nothing refused |
| Recorded rooms, real game data | counts are in the local version | the same, nothing refused |
| Faults put into Rust on purpose | 531 | 530 noticed. The last was half missed because of a hole in a check; the check is repaired and now notices it |

Each recorded room was also rolled back, and joined in the middle.

**Not proved:**

- Nobody has played on Rust, or shared a live room with TypeScript players; the real client was never connected.
- Only Chrome and Node (our server's) were used, no phone.
- No recording has a pilot beating a planet's defence fleet, or a room's last second.
- Only this fast machine was timed. Screen messages and memory have three rounds.
- Memory over hours in a browser. Outside it, nothing grew.

## 2. Speed and memory

In Chrome, with the whole game's data, medians. A step must fit into 16.7 ms.

| Made-up fight, 110 ships | Rollback of one second, ms, TypeScript | Rust | times as fast | One step, ms, TypeScript | Rust |
|---|---|---|---|---|---|
| many missiles | 144 | 10.8 | 13.4 | 1.55 | 0.15 |
| in wings | 92 | 7.6 | 12.1 | 0.92 | 0.10 |

Real fights gain about as much.

**In the game a rollback costs a little more than that.** Before it the game takes out what the players have, in case the engine breaks down on the way. What that costs goes by how many ships belong to a player (their own, escorts, fighters), not by how many there are, and not by the length of the rollback. Measured in Node, 1 January (`packages/nova/scripts/rust_core_benchmark.mjs`, on a computer that had other work too):

| Room | each time | a rollback of 10 steps, with it |
|---|---|---|
| four pilots and the system's traffic | 0.1 ms | 0.4 ms |
| 110 ships of the room's own, four pilots, some 20 fighters | 0.35 ms | 1.6 ms |
| the same, all 110 called in by one player (`--owned`) | 1.1 ms | 2.9 ms |

All three are made-up rooms. In a game the ships around you are the room's own, as in the first two rows; the third is the worst there can be.

The same is done every 15 steps, and after a picture in which a player did something that must not be lost (money, cargo, a mission, a kill, a round fired). In the second room, with one pilot made to kill 14 ships in 13 seconds, that came 20 times more, and its mean step was not measurably longer.

Real fights give the same picture, in proportion rather less.

**Loading.** The first load of a system is slower in Rust, mostly because it reads the game's tables once. A kept engine is no slower from then on. Joining the fight in wings one second behind, tables loaded, takes Rust 113 ms until caught up, TypeScript 280.

**Memory** with six seconds of saved states: less than TypeScript in large fights and in the ordinary stock room, more in ordinary rooms with plug-ins.

**Unexplained:** saving the state of two real fights takes a little longer than on 27 December; their rollbacks are clearly shorter.

## 3. Known differences, and what is refused

**Where Rust differs from the TypeScript it was ported from:**

- A ship with an outfit or weapon that is in no game file flies crippled in TypeScript; Rust refuses it. In the end both are to ignore the item (#495).
- A captured ship's very long name can end in half a character in TypeScript, never in Rust.
- Late joiners could lack data in TypeScript. Never in Rust; since repaired on main.
- Rust has upper limits against broken data, all above the game files here.
- Hit shapes with edges under 1/500 pixel can collide differently; no game file has any under a pixel.

**Faults of TypeScript that Rust copies**, to be changed in both together:

- Moving into a captured ship escapes your own self-destruction; a second pilot can get your old hull (#494).
- An outfit gained in flight stops held fire (#485).
- Disabled players are always refused repairs, probably wrongly (#478).

**Refused weapons:** one that releases a fighter where its shot ends, and a chain of more than 8 kinds of weapon. A system that can contain one can't be entered; a pilot who has one is turned away (appendix C).

Any other refused input costs only itself and what depends on it. Two kinds that no client sends are refused by Rust alone (appendix C).

## 4. What a switch-over would need

- **Engine.** Send the screen the rest: 49 kinds of state and 37 of 41 kinds of event are missing. The client acts on 15 of the 49, or missions and escorts go wrong. Without eight events nobody lands or changes systems (appendix D).
- **Client.** Tell the player about a refused input and give back the ship or money. Load data and system separately.
- **Server.** Run or check rooms with Rust, report every refused input, and say which moments are settled.
- **TypeScript's changes since.** Rust now equals the TypeScript of 30 December (`19926c6b`): your rule on submunitions, the repair for captured ships (#500) and beams that release weapons, read from the game files (#505), are in. #485, #494 and #495 are not repaired on main yet; each is then changed in both (appendix F).

## 5. What is yours to decide

Recommendations: the coordinator's.

| Question | Choices | Recommended |
|---|---|---|
| **1. Does this go to main, and how?** Already ruled: only as one commit | a) not yet: it falls behind with each change; b) as unused code; c) as the start of a switch-over | **a.** First wire it up on the experiment's branch and let people play. Unused code doubles the work of engine changes |
| **2. How does the screen get the rest?** | a) Rust sends everything, as TypeScript does; b) the client asks for a whole ship when it needs one | **a.** b covers only 16 of the 49, and makes saving and landing wait |
| **3. How does a newcomer learn whom the room turned away?** | a) by a new field in the network messages: a new protocol version; b) not at all | **a**: without it, rooms can drift apart |
| **4. What identifies the game data?** Rust refuses a system made from other data | a) the players' files; b) the data as read, which takes time at each start; c) a version number from the server | **b.** Measure its cost first |

**Only if the game is to switch** (recommended in italics):

- **5.** Are the copied faults repaired in both engines before the switch, or in Rust alone after it? *In both, before: then each can be tested against the other.*
- **6.** Is a small made-up room (0.5 MB) shipped to speed up the first six rollbacks in a system? *No: preparing the program once (question 7) does as much.*
- **7.** Does the client keep one engine from system to system, prepare the program once, or start afresh? *Keep one: it saves reading the game's data at each jump, for some 13 MiB in a made-up fight.*

---

# Appendix

Here names of commits, scenes and files are used. Details are in `PROGRESS.md`, `NO_PANIC.md`, the `DESIGN_*.md` files and `bench/README.md`.

## A. What was measured, and where

| Word in the text | Commit |
|---|---|
| the engine as measured on 29 December | `4f9c59a84`. The engine's code (`rust/crates`) is unchanged up to `f1e526984`, on which the last round of review began; after it come the repairs of that round (section I) |
| the final engine, all figures of section 2 | `ed764e0c`; later commits change checks, benches and notes only |
| Rust of 27 December | `0042cd53` |
| before and after the change to how saved states get their memory | `ac3e1b26`, `5dcd516f` |
| the repair of the rock lookup | `83902855`, after `4f9c59a84`; in all figures of section 2 |
| the TypeScript it equals | `19926c6b`, since the oracle move after this report. All tests and figures of sections 1 and 2 were made against `3d226d0c` |

**The fight's own tables and the whole game's.** Until 29 December every bench loaded only the game data that a fight itself needs. A client has the whole game's. With those, rollbacks of the two large real fights were clearly longer, with the same results to the last bit. The cause: to find the rocks near a shot with a proximity fuse, Rust went by the longest fuse in all the data, not in the room, and so asked about far more rocks than needed. It is repaired: Rust now goes by the longest fuse of the shots in the room. A count over all 310 made-up scenes, four real fights and 600 random rooms made for it found the same rocks as a plain search through all of them. What else was found to grow with the game's data costs little. TypeScript has no such bound: it asks with each shot's own reach, so nothing is to be done on main. **All figures of real fights from before, among them those of 25 December, are with the fight's own tables**, and so are those of 24 to 29 December below unless they say otherwise. Those of section 2 have the whole game's.

A round of timing counts only if nothing else used half a core or more in any 10 seconds of it, and the graphics chip was under 10%. "A-A" is the same build measured twice; a difference no larger than that is noise. Machine: AMD Ryzen AI MAX+ 395. Rust ran as wasm.

**The last timings**, 30 December, Chrome, TypeScript against Rust, the whole game's data in both, 9 rounds (joining 7, screen and memory 3), windows in which the machine was disturbed left out. The made-up fights:

| | rollback of 8, TypeScript | Rust | in frames of 16.7 ms | rollback of 60, in frames | snapshot, TypeScript | Rust |
|---|---|---|---|---|---|---|
| `missiles110` | 22.4 ms | 1.43 ms | 1.35 / 0.09 | 8.6 / 0.65 | 250 µs | 23.0 µs |
| `wings110` | 17.0 ms | 1.09 ms | 1.02 / 0.07 | 5.5 / 0.45 | 195 µs | 21.8 µs |

Joining `wings110` one second behind, tables loaded, from the moment the message is there: loaded after 46.5 ms in TypeScript and 86.7 in Rust; caught up after 280 and 113 ms at normal speed, 455 and 131 at twice the speed. The figures of real rooms, the comparison with 25 and 27 December, first loads, messages to the screen and memory are in the local version.

Rust in Node, 29 December, `4f9c59a84`, medians of 7 rounds:

| µs | step | snapshot | 60 steps without snapshots | rollback of 60 | A-A of the rollback |
|---|---|---|---|---|---|
| `missiles110` | 157 | 25.0 | 9,180 | 10,889 | 0.0% |
| `wings110` | 104 | 22.8 | 6,343 | 8,013 | 0.0% |

**Earlier, and not to be read as today's:** Chrome, 24 December, `c5344fc4`, before the last speed work (`bench/RESULTS_WAVE4_2026-12-24.md`). A rollback of 60 steps, TypeScript to Rust, in ms: `bench50` 10.0 to 0.82 (12.8 times), `bench110` 30.6 to 2.4 (12.9), `bench200` 50.6 to 4.1 (12.3), `dense50` 34.3 to 3.2 (10.9), `dense110` 82.2 to 8.0 (10.4), `missiles110` 140 to 14.9 (9.4). `wings110` was never compared with TypeScript in Chrome.

## B. Loading, joining, cold rollbacks, memory

The figures are of real fights and rooms and are kept in the local version. What can be said here:

- **First loads** were measured three times (two tables of `t22`, one of `t23`). The last one, 20 new processes for each build, finds no difference between `ac3e1b26` and `4f9c59a84` beyond that of a build with itself. One of the earlier two had shown a real-data room slower. All three are given in the local version.
- **Cold rollbacks.** A client loads tables and room apart, and so meets an emptier memory than the benchmark, which loads one bundle.
- **An engine that is kept** (`wings110`, ring of 360, `keep_memory.mjs`): 53.4 MiB with the first room, at most 66.4 after six changes of system, 58.9 if the old ring is given up first.

**The client proposals**, functions compiled as counted in Node, the rest in Chrome on 30 December (figures in the local version):

| Proposal | Compiled in Node (`mission_jump_in`) | In Chrome |
|---|---|---|
| start afresh, as today's client | 885 with one worker; 3,540 with four that follow each other | the slowest load, and the first 6 rollbacks slower |
| compile the module once and post it to each worker | 940 | the load clearly shorter; the first 6 rollbacks as fast as later ones |
| end the old worker later | 2,683 | not measured |
| keep the worker | – | by far the shortest load, as the tables are there; the first 6 as fast; memory above |
| a warm-up room | – | the first 6 as fast, no more; it costs time itself |

After the first six, Chrome shows nearly no extra cost, unlike Node, where the next 18 stay a little slower.

## C. What is refused

**Of a wëap.** Nothing in the local game data has any of it.

| Refused | What TypeScript does | To port it |
|---|---|---|
| a submunition that is a bay | puts a fighter in the room where the shot ended | large |
| more than 8 kinds of wëap in one chain of submunitions | no limit | small for a higher limit, middling for none |
| more than 16 submunition entries of a wëap, 1,024 children of an entry, 64 of a wëap from one oütf, 6 oütfs that feed one wëap | no limit but the room's | small |
| a guidance that there is none of | the shot flies unguided | none, only broken data |
| a shot without a sprite sheet or frames, a beam without its animation | throws | none |

**What falls with the first two:**

| What has it | What is refused |
|---|---|
| a ship that is there from the start; an armed stellar | the whole room |
| a düde, flët or përs that may spawn, a reinforcement, a defence fleet, a përs' gift | the whole room, even if none ever comes |
| a fighter of one of their bays, or a fighter's fighter | the whole room |
| an arriving pilot, or a fighter of their bay | that pilot, and what follows them |
| a mission's ship, or a fighter of its bay | the input that brings it, with the mission |
| an oütf or shïp bought on the ground | the pilot, at lift-off |
| an oütf or shïp that an input gives a ship in flight | that input |
| a ship that a capture brings by a mission | that input; the prize stays |

An oütf that is only in the data, and on nobody, refuses nothing.

**Also refused:** a ship with an oütf or wëap that the data do not have; any state of a ship that the engine does not know, by its name; numbers and lists past the limits in `NO_PANIC.md`, "Counts and sizes"; an armed stellar that comes after a ship in the room's order.

**Refused though TypeScript takes it, and no client sends it.** Only the input falls, whole, and the step names it:

- a ship whose name inside the engine is the empty text, or that says that such a one is its owner or carrier;
- an accepted mission in whose place a part of the system would go: a planet, the asteroid field, the room's own object. TypeScript takes the planet away. Then the next player to join was refused, if somebody had bribed that planet. The real game client names only a computer's ship there.

## D. What the screen is not told yet

**15 components whose reader sends an input by itself:** `PendingStellarSetStrings`, `Missions`, `ControlBitsComponent`, `Credits`, `GameDate`, `ActiveRanksComponent`, `AggressionSuppressGovtsComponent`, `SystemLegalRecords`, `CombatRating`, `PlayerEscort`, `MissionShipComponent`, `ControlledBy`, `EscortIdentity`, `GateArrival`, `WormholeWindow`.

**12 that decide what a key press sends:** `Boarding`, `ShipOfferSpentComponent`, `AggressionComponent`, `ContrabandScanned`, `CronStates`, `JumpRouteComponent`, `Autopilot`, `DominatedStellars`, `StellarBribes`, `StellarHaggle`, `SystemVisit`, `FuelHaggle`.

**6 that only show something:** `ActiveSecondaryWeapon`, `PlayerNames`, `SentHail`, `FoldState`, `ShipPaint`, `NoRespawn`.

**16 that nobody reads in flight**, but that a landing or a save would lose: `StoredShips`, `EscortPayroll`, `PendingMissionNotices`, `PendingAutoAbortShips`, `ReinforcementCalls`, `BombFuses`, `EscortLanding`, `TurretAim`, `StrictPlay`, `CarriedClock`, `PendingMissionJump`, `HyperspaceArrival`, `RoomSpeed`, `TractorShot`, `MercyHaggle`, `EscortOrders`.

**8 events that end in an input:** `LandEvent`, `FinishJumpEvent`, `GateTransitEvent`, `MissionSystemMoveEvent`, `EscortJumpEvent`, `EscortLandedEvent`, `FighterDockedEvent`, `FightersAbandonedEvent`.

**29 other events:** sounds (`SoundEvent`, `PlayerSoundEvent`); pictures (`AsteroidBreakEvent`, `BombExplodedEvent`, `CargoJettisonedEvent`); messages (`ContrabandScanEvent`, `BoardingBlockedEvent`, `BoardingRepelledEvent`, `PlunderSelfDestructEvent`, `PlayerPlunderedEvent`, `BoardGrantEvent`, `CaptureAssignedEvent`, `BayCaptureEvent`, `EscortRepairedEvent`, `ShipDisabledEvent`, `ShipRepairedEvent`, `AssistCompleteEvent`, `RescueBoardedEvent`, `MissionCargoRetrievedEvent`, `FightersRecalledAtJumpEvent`, `DistressCallEvent`, `StellarDominatedEvent`, `ReinforcementArrivalEvent`, `LandingRequestEvent`, `LandingClearedEvent`, `LandingBlockedEvent`); not heard by anybody from the simulation (`ControlEvent`, `ChangeSecondaryEvent`, `ControlState`).

**The two ways to bring the rest** (section 5, question 2). All figures are estimates; none was measured.

| | (a) everything is sent | (b) the client asks for a whole entity |
|---|---|---|
| Covers | all 49 | the 16; the other 33 are read in flight and have to be sent all the same |
| Bytes | nothing while nothing changes; under 100 a ship for the three that change every tick for a while; a few KB in the picture of a kill or a mission's step. Beside 21 KiB for 110 ships | nearly the same |
| Encoder | perhaps a tenth more | nearly the same, and some tens of µs for each question |
| Client | nothing | saving, landing and escorts that go along wait for an answer; an escort that vanished can no longer be asked for |

**Cost of a message.** Measured again on 30 December in real rooms (figures in the local version). On 24 December, with a prototype on made-up fights: 26 µs a picture for 110 ships on the engine's side, where TypeScript took 402. The number for the whole state cost 360 µs against 820. A display must be started over before it has been told 2 million texts, which takes a room more than ten hours even with a pilot coming every minute; the engine then says so.

## E. The changes in the client and the server

From `PROGRESS.md`, "Switch-over work in `packages/`", which names the places in the code.

- **Messages:** a refusal says which input of the record it means, and with which ship it fell; every dropped input is reported, not only ships.
- **Client, after a refusal:** an escort goes back on the roster; a hire is kept with what was paid; a pilot goes back to where they came from, with the fleet; a mission's text that was refused is given up and not sent for ever; a lost fighter's round stays owed until its carrier is in.
- **Handing over records:** an infinite number is written `1e400`, not `null`; `ShipControl` is taken off a ship also without a room.
- **Forgetting:** `forget_unused` only for moments for which the relay takes no more records.
- **Starting:** the module compiled once, the worker kept, no warm-up room (section 5, questions 6 and 7).

## F. Faults of TypeScript

| Fault | In Rust | State |
|---|---|---|
| #494, first part: a pilot who self-destructs and moves into a prize lives (`ts_bug_capture_self_destruct`) | copied | open |
| #494, second part: a second pilot gets the first one's old hull (`ts_bug_capture_old_hull`) | copied | open |
| #500: two prizes taken for one ship | repaired, as on main (`escort_identity`, `escort_identity_copies`) | repaired |
| #505: the file reader dropped what a beam releases | repaired, as on main (`loops_file`) | repaired |
| #485: an outfit change in flight drops held fire and resets reloads | copied | open |
| #478: a disabled player is always refused a repair | copied | open; "probable", by its own text |
| a pilot is refused and their escorts are let in, without a leader | copied | reported |
| #495: an oütf or wëap that the data do not have | refused instead | open |
| #496, #497: a late joiner lacks data | never there | repaired on main |
| #490: a ship keeps values worked out from outfits it no longer has, after a visit to a spaceport | not in the engine | repaired on main in the landed screens; Rust already works out what such a ship comes without (`escort_returns`, `prize_names`) |
| a captured ship's name cut in the middle of a character (`ts_harness/repro/capture_name_boundary.json`) | the half is left out: a known difference | open; TypeScript itself doesn't carry the half through a baseline |
| a ship may be called "" (the empty text); its shots then have no owner. No client sends one | refused, with what depends on it: a known difference, one line to take back (section C) | open |
| an accepted mission may take a planet or the room's own object away. No client sends one | refused: a known difference, one line to take back (section C) | open |
| a ship that comes out of a jump with a brake of -1 has no number for its place and speed; no client sends one | copied | open |
| a record whose ship is a text makes the host fetch everything anew | the input is dropped | open |

The scenes named with a copied fault pass because Rust does the same. They must change with the repair.

**Still to change in both together:** #485, #494, #495, once they are repaired on main.

**Weapons that release each other, and beams that release weapons, stay for good.** Each weapon's own `SubLimit` bounds how often a chain releases it, at least once unless it releases itself; so every loop ends. Scenes `loops_limits`, `loops_ring`, `loops_beam` and `loops_file`. A chain of more than 8 kinds of weapon is still refused.

## G. Before this goes to main

- One new commit of the final tree, never the history, and `check_outgoing.mjs` over it.
- Three files of the made-up game data in `packages/novaparse` and `packages/nova/test_fixtures` differ from main's, for scenes that need them. They would come along.
- Checked on `ed764e0c`, the final engine: the coordinator's recheck (every recorded room, every weapon of the installed files, joiners in all 321 scenes, seed 43980) and the hub's (seed 11300), all alike. The long random run (seed 43970) was alike too, except that the list of scenes for one load check was out of date; it is made anew, and its scenes load. The deliberate faults: section 1. After it only checks, benches and notes changed.

## H. What still holds of the first report (23 to 25 December)

- **Compiling Rust for the machine itself instead of the browser** gains little: 1.2 to 1.4 times. In Node, `wings110` and `missiles110` show the same, 1.3 times.
- **TypeScript's own speed.** Three cheap repairs were estimated at 1.3 to 1.6 times. Measured on main, one gave about 10%, the others nothing or a loss.
- **Several cores for one step** would gain little: the order of random numbers and events is fixed, and a step is too short.
- **Opus 5.6 and Gemini 4 Neon on speed.** Four passes by 5.6 came first and cut rollbacks by about half in the workload each aimed at, the last by 1 to 11%. One pass by Neon on the complete engine then took off another 10 to 28%, mostly by structural work that 5.6 had not been asked for. Its work also brought in two faults, which a review found and the tests of the time had not. The two had different tasks and starting points, so this is no contest.
- **Quirks of TypeScript that were ported on purpose:** a weapon can't fire until its reload time has passed since the clock's zero; collisions ignore the edge where space wraps around; positions lose a little precision when wrapped.
- Its speed figures and its list of what is missing are out of date.

## I. The last testers

Three testers who had not worked on the engine, on `f1e526984`, `7c0ae6f8` and (rooms of many pilots) on the state after both.

**What held.** One: 3,860 rooms with random values in the game's data, 2,300 of them also as wasm and with rollbacks; 925 runs of what the screen is told; 270 late joins; four rooms of 600,000 steps, alike at every check (that says that the two engines stay equal, and nothing about memory); 2,070 broken data files through both file readers. The other: one engine kept over about 3,000 rooms and 400,000 steps, with rollbacks, broken inputs and refused rooms in between; about 11,900 steps that were computed and taken back; memory flat after 68 to 126 rooms, at 32 to 44 MiB. All in Node.

The third: 736 rooms of 3 to 8 pilots, 386,000 steps, 153,000 rollbacks, with records that overlap, rare events in one tick, and values at their ends. Nothing that ordinary play reaches.

**What they found:**

| Fault | State |
|---|---|
| a peer called "sim" was taken for the engine's own | repaired |
| a captured ship's name cut in the middle of a character | known difference, section F |
| a blast radius below 0 let explosions hit where TypeScript's don't, and the other way round. No valid shape is concerned. What such a radius should mean is open for both engines (#503) | repaired |
| a beam without length and width hurt nobody; in TypeScript it hurts what it starts in. Two weapons of installed plug-ins are of that kind | repaired |
| after 2 million texts (some hours with pilots coming all the time) the screen's side could take one entity for another | the limit is halved. The engine then sends nothing more, by name; the screen's side, not built yet, must start over |
| a record can name anything as the maker of a mission's offer, and marks it. No client names anything but a computer's ship. On a pilot's ship the mark closed the room to every later joiner | repaired |
| the same mark on a shot in flight broke the engine at the next rollback; on a planet or a rock it closed the room too (seen while the one before was repaired) | repaired. A saved state now takes the short way for shots only if the shot has nothing unusual at all |
| the same with the one object that stands for the room itself: TypeScript stops there with an error, Rust took it away | repaired |
| a date with a month past the twelfth, which only a data file or a saved game can bring | repaired |
| a ship whose name inside the engine is the empty text | refused; TypeScript takes it. No client sends one |

Found by our own rooms afterwards: the accepted mission that takes a planet away, and the fighter whose owner is the empty text (both section C; each closed the room to later joiners); a planet whose government is the empty text, which TypeScript counts as none when somebody offers a bribe (only made-up data: neither file reader can give one). All repaired.

**What a joiner lacks.** A fighter whose carrier died while it flew home keeps an outline that a joiner's copy of it lacks. TypeScript's two peers differ in the same way. Nobody reads it: altered on purpose in running rooms, it changed no step and no picture.

**Why the plug-ins' beams were missed.** The recorded sessions fire only what the ships there carry, and the check of all systems loads every ship but nobody shoots. Now every weapon of the installed files has been fired at small and large ships, also with rollbacks. The counts are in the local version.

**Deliberate faults.** One tester planted five, and four were seen. The fifth, in what the screen is told after names are forgotten, looked harmless and is not: a ship that can't move can point at a pilot who has the number of one who has left. There is a scene for it now, in which the fault shows.

**Since then**, on `b8a5b3f8`: one engine kept over 2,450 rooms (925,515 steps, 219,815 messages to the screen compared); 3,936 rooms whose screen heard nothing for a while, 2,027,568 steps; 300 rooms with random data; every weapon of the made-up data; 400 broken data files. All alike.

**Then**, on `24677a09` and the commits after it: four rooms of many pilots, 106,800 to 155,200 steps each; and rooms of 3 to 8 pilots in which every kind of message names any object there is: ships, shots, beams, rocks, cargo boxes, planets, the asteroid field, the room's own object, names of nobody. 1,500 rooms, 759,197 steps, 321,503 rollbacks that overlap, 4,497 players who joined in the middle (32 of the rooms counted twice, played again after the repairs). No message broke the engine. Of the first 600 rooms 31 were marked: 28 by the planet that an accepted mission takes away, one by the fighter whose owner is the empty text (both above), one by a place that is no number (section F), and one by a mistake of the check. Of the next 600 one was marked: a fighter called home in the very step in which it is launched has no outline, and a joiner's copy has one. TypeScript's two peers differ in the same way; it is read only for a carrier whose picture has no width, which no known file has. Of the last 300 none was marked. When the 32 were played again after the repairs, only the room with a place that is no number was left, which nobody can join in TypeScript either.

**Empty texts and zeros.** TypeScript often asks whether a text or a number "is there", and an empty text or a 0 is not. By its own type checker there are 239 such places; 45 ask a number. Each of the 45 does the same in Rust. Of the texts three differed: the ship without a name, a planet's government, and the weapon that an outfit feeds (no effect seen). Then all 123 text fields of the made-up data were emptied one after the other, in fifteen scenes each: 1,845 rooms. This showed that the first repair of the planet's government went too far: a computer ship that looks for a port does not count the empty text as none. That is repaired too, and none differs now; some are refused, by name. Emptied at random: 1,500 rooms, none different but by the planet's government.
