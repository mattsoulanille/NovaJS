# What a first run in a fresh process pays, and what to do about it

A plan, written before the code, at ac3e1b26. It has no timings.

- [R]: read in the code, or in `node --v8-options` (Node 22.22.0).
- [?]: an assumption that the measuring has to show.

## 1. In short

- The first load, step and rollback in a new process are slower than all later ones. Most of that should be V8 compiling [?].
- **Today's client would pay it at each jump, not once per visit.** It makes a new `Worker` for every system that is entered (`client/system_entry.ts`, `makeSimulation`), and ends the old one before that (`teardownLiveSimulation`, `worker.terminate()`) [R].
- The cure needs nothing new in the engine. The page compiles the module once, plays a small room before the real one is there, and keeps the engine from room to room.
- First comes the tool that measures (step 1). Each later step is kept only if that tool shows its gain.

## 2. The parts

| | Part | When it is paid | Needs the game's data? |
|---|---|---|---|
| a | **Compiling the module**, making an instance | once a module | no |
| b | **Compiling at the first call:** V8 compiles a function when it is first called (`--wasm-lazy-compilation` is on [R]) | the first load, step and rollback, each for its own functions | no, only something to call them with |
| c | **Slow code until the fast one is there:** Liftoff's first, TurboFan's for what runs often (`--wasm-dynamic-tiering` [R]) | the first load and the steps after it | no, as (b) |
| d | **Memory growing:** `memory.grow`, and the first touch of each page | the load's highest point; new slots of the ring | no, only the size |
| e | **The engine's own first times:** the shapes of the wire (`OnceLock` [R]), work lists that get their size, new slots of the ring | the first load, steps and rollbacks | in part |
| f | **The JS side:** the text to bytes, the copy into wasm, its own cold code | each load, more at the first | yes |

(a) to (c) belong to the compiled module, (d) and (e) to the instance. Instances of one module share what is compiled.

## 3. What to build

### Step 1: `ts_harness/first_run.mjs`

It measures the parts apart (section 4). No change of the engine. Of step 2 it needs that an engine can be made of a module.

### Step 2: one module

`loadWasmEngine` takes a `WebAssembly.Module` as well as bytes, and `compileEngine(bytes)` makes one. A page compiles as it opens and hands the module to each worker: a module can be posted. That leaves (a) out of every load but the first, and (b) and (c) out of every worker after the first.

V8 also shares compiled code by the module's bytes, by itself, but only while another module of the same bytes is alive. Today's client ends the old worker first, so nothing is left to share. Counted in Node on `mission_jump_in`, functions compiled in all the workers of one run: A 885; four workers that end before the next begins 3,540, four times A; the same with the last one still alive 2,683; one module posted to all 940. So keeping the old worker until the new one has compiled would do a part of it without a posted module. These are counts, no times, and of Node alone: `terminate()` is not waited for by the client, so in Chrome the two may overlap [?].

### Step 3: a warm-up

`warmUp(engine, room)` in the harness, of calls that exist: `load_bundle` of a small room, its inputs, some steps, a snapshot before each, some rollbacks. Then the real room is loaded in the same instance, which so has its memory too (d).

- **In which instance?** The same one, unless the memory rule (section 5) forbids it. Else in a second one of the same module, which is dropped; then only (b) and (c) are warm.
- **Which room?** A bundle brings its own tables, and neither uses nor changes the current ones [R]. So the room may be of the synthetic set, which is our own and in the repository. Three are compared:

| Warm-up room | What it tells |
|---|---|
| the very room that is loaded after it | the most that any warm-up can give |
| another real room | how much hangs on the room |
| a synthetic one with ships, shots, beams and a baseline | what we could ship |

- **How long?** 0, 60, 300 and 1,000 ticks. TurboFan starts by how much has run, so there is a point after which more gives nothing.
- **What may not happen:** a trace of it in the room that comes after. A room after a warm-up must be the one in a fresh engine: state with all numbers, digests, dropped inputs, the first message to the display. `apart.mjs` asks that already of a whole bundle between two rooms, and gets the warm-up as one more case.

### Step 4: the engine that stays

With one worker for the whole visit a jump is `load_room` in a warm engine. With a new one for each system it is compiling, tables, room and warm-up again. J against N, L and P below says (K is the best case) what that choice is worth.

**Its cost is memory.** The room before and its ring are there until the new one is taken [R: `install`], so that a refused room leaves the old one as it was. `first_run.mjs` tells the memory with a full ring of 360 and after the new room was loaded beside it, but its ring holds one state 360 times.
`ts_harness/keep_memory.mjs` goes from room to room, each with a full ring of its own last states. Two moments of `wings110` (110 ships), ring of 360, measured 2026-12-28 (memory does not depend on a quiet machine):

| MiB | the new room beside the old ring | the old ring given up first |
|---|---|---|
| a fresh engine, its first room with a full ring | 53.4 | 53.4 |
| highest after six changes, which it has reached by the fourth | 66.4 | 58.9 |

It levels off: what a load leaves free, the next ring takes. With large tables the change adds a smaller share.

The old ring can be given up with what there is: `snapshot` of now, then `forget_unused` on it. What that costs: a room refused after it leaves the old one running, but it cannot go back to before that moment. A record that comes late for an
earlier tick could then not be taken, and the peer would have to be sent a baseline. The tool tries a damaged room in both ways: it is refused, and the old room goes on alike. Without giving up, the old room can also still go back.

### Not planned

- **Compilation hints** in the module: an experimental flag in V8, off [R].
- **V8's flags:** a page cannot set them. They serve the measuring only.
- **A smaller module:** only if (a) or (b) turns out large after step 3.

## 4. How to measure

One sample a process, the runs by turns, medians with lowest and highest, two cores or more (on one, V8's compiling runs on the load's own clock).

The ways a client could go, each in a worker:

| Run | |
|---|---|
| **A** | the page's first worker: everything cold |
| **N** | a new worker that compiles the bytes itself, after others did so, played and were ended: today's client at each jump |
| **L** | the same, but the last of the others is still alive while the new one compiles, so V8 can share its code |
| **P** | the same, but the page has posted one module to all of them |
| **K** | the worker is kept, with its tables and a room with a full ring; only the room is loaded. It is the SAME room each time: the best case, for lists and ring slots have its sizes already |
| **J** | as K, but the room before was ANOTHER one of the same tables (`--other`): what a jump would be |
| **W** | as A, after a warm-up |

Two more tell the parts apart: **B**, a new instance of a module that others in the same worker have played on; **D**, as B, after one large `alloc`, written and given back.

- **A − B** is the code, (b) and (c). **B − D** is memory, (d). **D − K** is (e), the least sharp, for the allocator's lists differ too [?].
- **(a)** is timed by itself: `compile`, `instantiate`. (f) stays inside the loads: `load_time.mjs`'s figures have it too.
- **N against P** is what posting one module gives over today's client; **L against P**, what it gives over a client that only ends the old worker later.
- At the end of each run the whole state is compared, all numbers of it, and not the digest alone.

All this is Node with `worker_threads`. V8's tiers differ in Chrome, so what is concluded from Node alone is marked as such until the last timings.

**(b) from (c)**, by V8's flags in processes of their own:

| Flags | What is left of A − B |
|---|---|
| none | (b) + (c) |
| `--no-wasm-lazy-compilation` | (c); (b) moves into (a) |
| `--liftoff-only` | (b), and slow code throughout: the upper end of (c) |
| `--no-liftoff --no-wasm-lazy-compilation` | neither. It should be about B; if not, the split is wrong |

**The acts**, one after the other in one process, each timed by itself, so none pays for the one before: `load_tables`; `load_room`; the first 60 steps, one by one; the first six rollbacks of 60 ticks, one by one.

**Beside each time:** pages of wasm, small page faults (`process.resourceUsage()`), and CPU time against the clock's, which shows compiling on other threads.

**The rooms:** an ordinary one and the fight of 110 ships, both with the full tables, and one synthetic scene whose numbers may stand in the repository.

**Chrome** last, by `bench/bench_chrome.mjs`, for the players have its V8: a new profile, a second visit, a reload. Chrome may keep compiled code between visits [?], but the bench's server says `no-store` [R], so it needs a header of its own for that.

## 5. When a step is kept

- **Step 2:** if P is below N by more than the runs scatter. If L is as low as P, the later end of the old worker is the smaller change, and it is named beside it.
- **Step 3:** if a synthetic room gives at least half of what the very same room gives. If it gives less, the question goes back to the coordinator with the numbers.
- Nothing that was fast gets slower: later loads, steps and K=60 as before, within the 3% there is for rollbacks.
- Memory after the room is loaded and played: at most 2 MiB more than without a warm-up. Wasm never gives memory back, so a warm-up may not go higher than the tables' own load does.

## 6. The ring, which is a step of its own

A slot of the ring that is new starts with no bytes and grows by 1,280 at a time, later by a sixteenth of what it has [R]. A snapshot of 110 KiB takes some 45 such steps, and each may copy all that is there. That is not V8's doing, and a warm-up does not help it. So a new or too small slot gets its room at once, by the size of the last snapshot and a 32nd more, at least 1,280 bytes. After a rollback the last snapshot is the one that was restored. The first of a room goes by the last one of the room before, so only a kept worker has a guess there; a fresh engine's first slot grows as before. It is only a guess: too small, or refused by the allocator, the slot grows as before. If the room before was much larger, one slot is too large. A full ring may not take more than some pages over what it takes now: in the synthetic scenes that were measured, 0 to 8 pages more with rings of 360 and 512, and 9 fewer in `fleet_spawner`. The coordinator has timed it against ac3e1b26: it stays.

How much of it players meet is less than `load_time.mjs` shows. There the first rollback makes 60 slots, since the ticks before it were played without snapshots. The game takes one after each tick, and while it catches up after each of the last 360 (`RollbackSimulation.fastForward`) [R], so it pays for them one by one, and the first rollback writes over slots that are there. `first_run.mjs` therefore measures both: the ring made in the rollback, and made as the game makes it.

**The rollbacks after those:** the first six fill the ring, the next 18 write over slots that were made for another tick, some of which are too small. `first_run.mjs --cold` tells both, in a fresh engine and after a warm-up room of 360 ticks with one rollback over all of them, as what they take beyond the same rollback later on.

V8 is not out of that by itself: it swaps in the fast code from another thread, by time and not by ticks, and the engine that has played the warm-up room is further on. That would be counted for the room. So everything is played for a second and 3 s are waited before the ring is touched, and `--flags` tells the same with the code held still, all slow and all fast. What the ring costs shows in all three; what shows in the plain one alone is V8's. Beside each figure stands what the same sum gives for warm rollbacks, and a figure no larger than that is noise.

The warm-up can spare memory only as far as its room is as large as the one after it (review 16). If the warm-up does not take that away in passing, the numbers are told and it is left.

## 7. Decided

- The warm-up room for measuring is of the synthetic set. Whether a game ships one belongs to the client, which is not approved: with its size and its gain it goes on the list of client changes in PROGRESS.md, and also whether a much smaller made-up room does the same.
- The coordinator times, in a quiet window.
