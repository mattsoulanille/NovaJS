# The game's tables apart from the room

A design, agreed by the coordinator with six conditions, which are worked in. Read at 8d52a52a; section 10 has the steps.

- [R]: read in the code.
- [?]: an assumption that a step has to show.
- There are no timings here. The measuring is the coordinator's.

## 1. In short

- **Two calls.** `load_tables(text)` reads the game's data once. `load_room(text)` reads a room or a baseline against them.
- **`load_bundle(text)` stays**, and is those two, one after the other, on the two halves of its text. So there is one way through the engine, and the old bundles go through it.
- **`Data` is split by type.** `GameTables` is what the data alone decide. It is shared (`Arc`) and nobody can write to it. `Data` is what belongs to one room.
- **A room starts with a copy of three small tables** that records may add to. Everything else that is large is there once, however many rooms.
- **What is refused, and its words, stay.** Which of the two calls says it tells whether the data or only this room is at fault.

## 2. Today

`scene::load_text` [R] parses the whole text into one JSON tree, goes over all its numbers, makes a new `Data` with tables of its own, and at the end prints all of it once to mark the numbers in use (`unused::for_good`).
A second room beside a running one has all of that again. `Data::game_data`, the JSON of all four kinds of record, stays for good.

`Data` holds three sorts of thing, mixed, down into `PlayerData`, `LawData`, `EscortData` and `EncounterData`:

1. what the game's data alone decide;
2. what the room decides;
3. lists that begin with the data's rows and to which the room and its records add.

## 3. What goes where

### 3.1 The text

| Part | Keys of the bundle |
|---|---|
| **tables** | `systemOrder`, `gameData`, `outfitOrder`, `weaponOrder`, `hulls`, `otherIds`, `systems`, `law`, `junk` |
| **room** | all others: `system`, `instance`, `fixedDeltaMs`, `genesis` + `statics` + `order` or `baseline`, `planets`, `encounters`, `defenseFleets`, `systemGovt`, `systemInterference`, `rules`, `travel`, `turnedAway`, `scene`, `allFlags` |

- `systemOrder` is with the tables because it says the stage, and what is read of a hull and which wëaps are supported depend on the stage [R: `hulls::look`, `validate_weapon`].
- `rules` stays with the room. It is small, and an old bundle has the limits of its own room's rule alone.
- `encounters.asteroids` stays with the room, though it is game data. It holds only the röids that the room can come to have, and a röid that cannot be played refuses today only the rooms that have it. As a table it would refuse all rooms.
- `planets` stays for the same reason: the spöbs of one room.

### 3.2 `GameTables` (shared)

- **Shïps:** `ship_ids`, `ship_names`, `ship_turn_rates`, `ship_blind_spots`, `ship_mass`, `ship_death_delay`, `ship_disable_fraction`, `ship_ai`, `ship_shield_image`, `ship_pd_vulnerable`, `ship_look`, `ship_state`, `ship_stock`, `hull_support`, `stock_support`. From `escorts`: `ship_frame_width`, `runs_away`, `escort_types`, `deal_ships`, `upgrades`. From `player`: `ship_contribute`, `fold_rate`, `cant_be_hailed`, `board.hulls`.
- **Wëaps:** `weapons`, `missing_weapon` (the row of those that a save names and the data lack), `weapon_ammo_outfits`, `any_exclusive`, `player.weapons`, `escorts.bays` (the fighters), and from `encounters` `asteroid_miner` and `pass_over_asteroids`.
- **Oütfs:** `outfits`, `outfit_ship`, `outfit_support`, `player.outfits`, `outfit_contribute`, `bombs`, `encounters.mining_scoop`, `law.outfit_scan`, `law.outfit_scrambles`.
- **Gövts:** `govts`, `govt_allied`, `govt_disp`, `hail_govts`, `law.govts`.
- **The galaxy:** `player.systems`, with each one's `planets` and `avgShips`; `law.systems`, with their links and places; `law.ranks`; `law.junk`.
- **The rest:** `stage`, `hulls`, `others`, `game_data`.

### 3.3 `Data` (one for each room)

- **Its own:** `instance`, all uuids and their order, `strangers`, `confirmed`, `interference`, `limits`, `rules`, `static_entities`, `travel` (stellars, names, spawn templates), `ai2`, `missions`.
- **Of `player`:** `system_id`, `here`, `hotkeys`, `initial_record`, `stellars`, `planet_spobs`, `room_*`, `avg_ships`, `fixtures`, `board.pers`, `peers`, `calls`, `spobs`.
- **Of `law`:** `here`, `reach`, `strings`, `notices`, `carried`.
- **Of `encounters`:** röids, field, përs, reinforcements, defence fleets.
- **Of `escorts`:** `kind`, `peer_kinds`.
- **What an input brings** is numbered in the room's own tables, as today. No record reaches `GameTables`.

### 3.4 The three that begin as a copy

| Table | What the data put in | What a room or its records add |
|---|---|---|
| `animations` (exit points) | one for each different set of a shïp | an entity whose picture has others |
| `weapon_state_statics` | every combination of supply of every wëap | a WeaponState that says something else (freed when no ship has it) |
| `cargo_keys` | the jünks and the six commodities | röids' yields, missions' cargo, what a pilot holds |

`any_bombs` starts from the data's as well, for a pilot can turn it on.

The first two have the data's rows first already today [R: `parse_game_data` runs before any entity], so their numbers stay as they are. `cargo_keys` has the röids' yields first today and will have them after the jünks.
Its numbers therefore change once, against the build of before. It is the only table whose numbers change.

**Nothing compares these numbers across engines or rooms** [R]. A snapshot stays in the engine that made it. Baselines, the bridge, trace and digest carry the strings. Whoever does look at raw numbers has one build and one bundle on both sides:

| Who | What it looks at | After the change |
|---|---|---|
| `state_hash`, `state_text`, `state_difference` (`run_wasm.mjs`, `nova_sim run` and `rollback`, the refusal tests) | the numbers themselves, before and after a rollback or a refusal | both sides have the new ones |
| `nova_sim reuse` (the REUSE part of `parity.sh` and `tiny.sh`), `pilots.rs`, `tests/interned.rs` | how many rows there are, are in use and were freed | the same counts: the same keys are read, and all that are there when the load ends stay for good |
| `derive_check` | the holds of ours and of TS | both are read into one `Data` |
| `plain_state.mjs`, `two_joiners.mjs`, `late_room.mjs`, `late_log.mjs`, `nova_sim same-room` | the state by name: cargo keys are strings there. Raw in it are only indices that are no such numbers (wëap and shïp in `origin`, the mission's, `animation`, `statics`) | nothing |

An old engine's `state_text` can therefore not be laid beside a new one's. 9.4 uses `state_by_name`.

**No walk over a hold in the order of the numbers was found** [R]. All that go over one:

| Order | Where |
|---|---|
| by string | `goods_keys`, `leave_pool` (the escorts' pool); `take_cargo` of a boarding pilot; the jünk that a boarding NPC takes; the jünk's upkeep; what a scan finds |
| of the hold itself, a list in the order of TS's Map | the tons summed; the mission cargo kept with a new ship; `check_hold`; the bridge; the digest |
| fixed | the six commodities that an NPC takes, from the one it drew |
| none | `jettison` empties the hold; a scoop adds one key |

`CargoKey` can be compared by number (`Ord`, like all numbers), and nothing found uses that. That is reading; 9.7 has to show it. If a walk by number turns up all the same, today's order is kept. The new one is not explained away.

A copy rather than "the shared rows, then the room's own": that would put a branch into every shot's way to its barrel. A set of exit points is 832 bytes [R], so this is some hundred KiB for some hundred different ones.

## 4. In Rust

```rust
pub struct Data { game: Arc<GameTables>, /* the room's own */ }
impl Deref for Data { type Target = GameTables; }   // and no DerefMut

pub fn load_tables(text: &str) -> Result<Arc<GameTables>, String>;
pub fn load_room(text: &str, tables: &Arc<GameTables>) -> Result<Scene, String>;
pub fn load_bundle(text: &str) -> Result<Scene, String>;   // parses once, splits the tree by key, then the same two
```

- **Why `Deref`.** `data.weapons[..]` is written some 600 times, and those lines stay as they are. What lay in a nested struct (`data.player.weapons`) moves up and gets a name of its own, for `player` stays the room's. A function that needs the tables alone takes `&GameTables`, and its callers pass their `&Data` as before. That holds for `derive`, `stocked`, `check_mounted`, `validate_weapon_tree` and `named_outfit` [R: what they read is in 3.2, and the numbers of `weapon_state_statics` that they give are the data's own rows].
- **Nobody can write to them.** There is no `DerefMut`, and nothing in `Data` has a `Cell` [R], so a line that would change a table does not compile. That is the proof that one room does not disturb another through them. No `unsafe`.
- **`Arc`, not `Rc`:** `tests/` and `nova_sim` hand scenes to threads [R].
- **`for_good`:** the tables have no marks. They are made before there is a room, so the only numbers in them are those of cargo keys, and a room keeps all of its own anyway. `for_good_text` makes sure of it in every check that uses it. (Before, every load printed everything.)
- **What a list has grown by is given back** once, at the end of `load_tables` (`shrink`), for the tables live as long as the page.
- **The verdict on an oütf has two states, and I would keep both.** While a bundle loads, `outfit_support` says only what cannot be read; its end adds what an oütf mounts (`note_support`) [R]. So today a genesis ship with several faults is refused for an unreadable oütf first and then for its wëaps in their order. With the full verdict there from the start it could name another of its faults. I found no ship that would be refused by one and not by the other [?]. The tables get both lists, and the load of a room asks the first, so the words stay without anybody having to show that they do.

**What it may cost a step:** one more pointer on the way to a table. If your timing shows more than the 3%, the hot tables become `Arc<[T]>` fields of `Data` itself. That is as many loads as a `Vec` has today, with the same sharing. I would not begin with it, for it hides which fields belong to whom.

## 5. In wasm

| Call | Does | Refused |
|---|---|---|
| `load_tables(ptr, len)` | reads the tables and makes them the current ones | 1 and the reason; the current ones and the room stay |
| `load_room(ptr, len)` | reads a room against the current tables and puts it in place of the one that runs | 1 and the reason; the room that runs stays |
| `load_bundle(ptr, len)` | as today | as today; it neither uses nor changes the current tables |

`load_bundle_derive_hulls` gets a twin, `load_tables_derive_hulls`. It is of the feature `derive_hulls` alone.

**Who holds what.** The instance holds the current tables (one `Arc`), and the room holds those it was loaded with (another). Tables go when neither has them. New tables while a room runs are therefore safe, and there are two sets until the next room.

**No room on the wrong tables.** Both texts have a `dataId`, and `load_room` refuses if they differ: `the room is of the data "b", and the tables there are of "a"`. Without it a room would load on the old tables after `load_tables` was refused, and part from the others later without a word.

- **Each call refuses a text without a `dataId`, or with one that is empty or no string.** So "neither has one" never counts as equal.
- The engine compares the id and does not reckon it. It is the harness's own until Matthew rules on what the page gives: `tablesText` and `roomText` write it, reckoned from the tables' part of the bundle.
- A whole bundle needs none, for its halves come from one text. The check is at the door of the two calls, before what they share with `load_bundle`. The tables of a whole bundle have no id, so no `load_room` accepts them.

**A key in the wrong text is refused**, for each call knows the list of 3.1: `gameData` in a room, or `baseline` in tables, would otherwise be passed over in silence. The tables refuse every key that is not of the list, a room only those that are: an unknown one there is passed over, as in a whole bundle.

**The bridge** knows strings by their address [R: `Interner`]; which addresses leave the engine, and how long each is good, is listed at the head of `crates/sim_wasm/src/lib.rs`. Every `install` empties it (`forget_sent`), and that stays right.

### What a client does, step by step

"Tree" is the parsed JSON. It goes when its call ends.

| Step | Calls | In memory at the highest | Afterwards |
|---|---|---|---|
| Opens the page | compile, make the engine | the module, and an engine without data | the same |
| Gets the data | `load_tables` | the data's text, its tree, the tables being made | tables |
| Joins | `load_room` with a baseline | tables, the room's text, its tree, the room being made | tables, room; then the ring fills |
| Plays | steps, snapshots, rollbacks | tables, room, full ring | the same |
| Jumps to another system | `load_room` beside the running room | tables **once**, the old room with its ring, the new room's text, tree and room | tables, the new room; the old one and its ring go |
| Is refused at the jump | `load_room` says why | as at the jump, up to the point of refusal | tables, the old room, untouched |
| Gets other data | `load_tables` beside the running room | the old tables, the running room with its ring, the new text and tree, the new tables | both tables, until the next `load_room` |
| Joins on the other data | `load_room` | both tables, the old room with its ring, the new room's text, tree and room | the new tables, the new room |

- **The highest point of all** is one of the last two rows or the first `load_tables`. Which one depends on the data and on the ring; step 3 measures it.
- On the JS side the text is there once more as a string, and for a moment as bytes.
- wasm never gives memory back. What the highest point took stays, as free room for what comes next.

## 6. Refusals

| | Tables refused | Room refused |
|---|---|---|
| What is wrong | the data that this peer has, or whoever wrote the text | this room, or what the server sent |
| Which rooms it concerns | all, until other data are there | this one |
| What a client can do | not play in Rust with these data | keep its room, ask the server again |
| Examples | a wëap without `exitType`; a submunition that the data lack; no `outfitOrder`; a sprite sheet without hulls; a gövt without `crimeTol` | an unsupported wëap on a genesis ship or a düde; an unknown spöb; a wrong clock; a component without support |

- Everything in the left column refuses every bundle already today, for every bundle brings it. So no room is lost.
- **A row that only cannot be used refuses nobody, as today:** `hull_support`, `outfit_support` and `stock_support` are in the tables, and only what brings the thing asks them.
- `load_bundle` goes over the numbers of both halves before it reads either, so it lists the same reasons as today. **One difference is left:** a whole bundle with a fault of structure in both halves names that of the tables, where today it can be the other. (And of two broken numbers that are no entity's, one in each half, the bundle names one and the tables theirs.)
  Of 51,881 broken bundles 77 are refused in other words for it: their `gameData` is no object with data, and the tables, which are read first now, say "bundle gameData has no Govt" before the ships' faults are named. Expected, and fine.

## 7. Bundles without tables apart

Scenes, benchmarks, recorded rooms and old files are whole bundles, and stay so on disk. Nothing has to be made anew. `makeBundle` stays. `bundle_text.mjs` gets `tablesText(bundle)` and `roomText(bundle)`, and that is all the harness needs to load any bundle either way.
`wasm_engine.mjs` gets `loadTables` and `loadRoom`, and `nova_sim` a command `apart`.

## 8. Memory

| | Today | Then |
|---|---|---|
| one room | text and tree while it loads; then tables and room | the same, plus the copies of 3.4 |
| a second beside the first (a joiner's reload, a gate, a jump) | all of it twice | the tables once, two rooms, a small text |
| other data while a room runs | twice | twice, until the next room |

**One thing to watch.** A load leaves free memory behind, and the snapshot ring fills some of it. A room's own load will leave much less, so in the second room the ring may make wasm grow more in its first rollbacks than today, though the total is smaller. So it is measured together with the room's load (10, step 3), and it is the reason to do the ring (point 3 of the hub's list) right after this.

Not in this design: `game_data` could shrink to shïps and wëaps, once the few fields that a room still reads of oütfs and gövts are typed.

## 9. How to prove that both ways are the same

1. **By construction.** `load_bundle` is the two calls, so a difference can come only from the split of the text and from what an earlier room left behind.
2. **Every scene and its baselines, three ways:** (a) whole; (b) apart; (c) apart, on tables on which another room of that scene has already played, with records and rollback (the genesis, then a baseline on the same tables). Compared at the load: `for_good_text` and `state_text`, both with their numbers, not only by name. Then the digest and the drops at every tick, and the state at the end. Native and wasm.
3. **Two rooms in turns on one set.** `nova_sim apart` does it, and `ts_harness/apart.mjs` in wasm, where one room runs at a time. (`two-worlds` and `two_bundles.mjs` stay for two different data.) It is what would find a thread-local cache that takes one room for the other. I read them for keys by address and found none in `sim`; that is reading, not a proof [?]. What the next room must not notice, each before a room on the same tables:
   - a room that played and ended;
   - a load that was refused, early and late (9.6);
   - a room dropped in the middle of a rollback: put back to an old snapshot, its inputs played again only in part, then the next `load_room`. The facts of the last hits (`HIT_FACTS`) are such a thread-local, and a load forgets them today [R].
4. **Against the build of before:** `state_by_name` at the load of every scene, old engine and new; then trace, digest and drops at every tick, over all scenes and the recorded rooms. This is the one that sees the new numbers of `cargo_keys` beside the old.
5. **TS stays the oracle:** the parity of all scenes, the recorded rooms, `two_joiners.mjs`. With the game files of this machine, which stay local, `derive_hulls.mjs` and `real_rooms.mjs`, the rooms of one data set all on one set of tables.
6. **Refusals.** `tests/broken.rs` breaks each field, and whole and apart must give the same reason, from the call that the key belongs to. `weapon_refusals.mjs`: all 89 ways and kinds, same words. `wasm_refusals.mjs`: the two new calls among the others, refused beside a running room, which goes on as its twin does.
   **A room refused in the middle of its load leaves nothing behind.** The twin comparison gets two refusals of `load_room`: an early one, at the first check of the text, and a late one, at the last check, when the room's tables, strings and marks are made already. The same two for `load_tables`. After each:
   - the running room and its twin stay alike, in state, digest and rollback;
   - the next refusal has its own reason and nothing of the last one's (`fault::NOTE`);
   - the next good load is like that of a new engine: `for_good_text`, `state_text`, the bridge's first frame (its `Interner`), and later the marks (`MET`, `TEXTS`);
   - twelve rounds of it do not make memory grow, as today's check has it.
7. **`cargo_keys`.** Three things together:
   - 9.4 over all scenes and all recorded rooms.
   - `nova_sim reuse`: its third run gives numbers out backwards, those of the load included [R: `scramble` is on before `load`], and wants the same trace, digest and drops at every tick. So each scene with a log already shows today that the order of the numbers does not matter there. It stays, and must run over the new scene.
   - **A new scene, `hold_of_all`:** one hold with a röid's yield, other jünks (one that breeds; one that decays, which here is the yield; one that the data do not have) and a mission's cargo, with a small freighter. The pilot takes a hulk's hold, scoops, the upkeep passes, throws everything out, scoops again; pirates take a disabled pilot's, who has all kinds too. The keys are chosen so that the order of the names is neither that of the old numbers nor that of the new ones: the röid's jünk is numbered first today, and the one that the data lack last. `hold_coverage.mjs --check` (in `tiny.sh`) wants each act to have happened with all kinds aboard. (Pirates take no mission cargo; it stays.) No scene had all of them in one hold before.

**Plants:**

- a room numbers a jünk anew instead of taking the copy;
- the copy of `weapon_state_statics` lacks the first of them;
- `dataId` is not compared;
- a text without a `dataId` is taken, and "neither has one" counts as equal; the same with an empty one;
- a refused `load_tables` leaves its half behind as the current tables;
- the load of a room asks the full verdict on an oütf;
- the cargo keys are left out of `for_good`, so a jünk's number is freed;
- `any_bombs` is not reset for the next room;
- a key in the wrong text is passed over;
- the hotkeys of the first room are kept for the second, which is in another system;
- 564 and 565, there with the scene: the jünk that pirates take goes by number instead of by name, and the same for a pilot who takes a hulk's hold. Both must be seen before step 1 and after it;
- `load_room` does not clear the noted fault when it is refused;
- `load_room` does not forget the facts of the last hits.

(That `load_room` takes the room's stage and not the tables' cannot be planted: a room's text has no stage, and `Data` cannot write to its tables.)

## 10. Steps

Each is a commit of its own that passes by itself, with its checks before the next begins.

| | What | Shown by |
|---|---|---|
| 1 | `GameTables` and `Data` apart, `Deref`, the two verdicts, the marks; still one call | 9.4, 9.7 with the new scene, all tests, parity. Then your timing |
| 2 | `load_tables`, `load_room`, `dataId`, native and wasm; `load_bundle` made of them; the harness | 9.2, 9.3, 9.6, the plants |
| 3 | `load_time.mjs` tells the tables, a room and a baseline each by itself, the memory with one room and two, and a second room's first rollbacks; README and DESIGN_BASELINE 3.7, 6.3 and 6.4 | your timing. A joiner counts from the room's text being there, with the tables loaded |

**Step 1 has nothing else in it**, so that a difference in the timing has one cause. The scene `hold_of_all` is a commit before it, on the old engine: so it is there for both sides of 9.4. Your timing measures the rollback of the four real fights, the turret fights, first and later loads, and the memory.

| Limit after step 1 | |
|---|---|
| K=60 rollback | at most +3% |
| `load_bundle` whole, a first load and a later one | at most +5% each |
| memory with one room | at most +1 MiB |

**If the pointer costs more than the 3%, I stop and tell you** before anything of the `Arc<[T]>` way (section 4) is written.

**Measured after steps 2 and 3**, with the tables there already and those of the full bundle:

- **A room's load by itself**, for the fight of 110 ships and for the ordinary room without shots. The goal for the ordinary one is about 70 ms at 2x: the median of the time from the moment the room's text is there until the joiner has caught up, with `--behind 1000`. It is a goal and no limit for a merge. If it comes out above 80 ms, we say what is left and where it goes. Beside it stand its parts: `load_room`, the ticks that fell due meanwhile, and those of the 1,000 ms.
- **Tables and room together:** no slower than the whole bundle today, +5%.
- **The ring in the second room:** the first six rollbacks of a second room on the same tables, the time of each and the pages by which memory grew, beside those of a first room.

DESIGN_BASELINE 6.4 says that reading into the tables that are there is not planned, because a refused load must leave the running room alone. This keeps that: a new room shares them and cannot write to them.

## 11. Decided by the hub

1. **`dataId`** is given from outside and only compared here. One that is missing or empty is refused by both calls. What the page gives is Matthew's to rule; until then it is the harness's own.
2. **`Deref`** without `DerefMut`.
3. **Röids and spöbs stay with the room** (3.1), so that what is refused does not change.
4. **The one difference in words** (section 6), for a bundle that is wrong in both halves, is accepted.
