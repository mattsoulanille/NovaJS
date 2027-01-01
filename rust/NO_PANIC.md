# No panic inside a tick

The rule: bad data or input is refused at load with an `Err` that says what, or
behaves as in TS. It never panics in a tick, nor as an input is applied. (Native
aborts on a panic, wasm traps and the instance is lost: `panic = "abort"`.)

Real behaviour on good data is unchanged: all scenes are bit-exact with TS.

## How it is kept

| where | what |
|---|---|
| `intake.rs` | every number of a bundle or a record is finite and at most 2^53; every list at most 65535, but for those that are as long as the room is full or old (below); `count` and `index` for what sizes or indexes something |
| the parsers (`scene.rs`, `spawn.rs`, `bays.rs`, `encounters.rs`, ...) | each field's own rule: a wëap's frames and hulls, a dangling id, a bad AI state, duplicate keys |
| `known.rs` | what a ship of the bundle holds and the engine would lose without a word: refused by its name (below) |
| `spill.rs` | the tables that have no bound worth a fixed size take what comes (below) |
| `limits.rs` | the small tables that are left (below), and what a ship of the room must have for its first step (`check_ships`) |
| `InputLog::from_json` | each input, before any is applied: one that no room can take is noted, and dropped when its tick comes. What is no log is refused whole |
| `scene::check_weapons` | every wëap of every ship that can come into the room, with its submunitions and its bays' fighters. The bundle's own ships, templates and grants: an error at load. A mission's ship or an entrant: the input that brings it is dropped |
| `wire.rs`, `player::arrival` | a ship that an input brings, read from the record: decoded as TS decodes it, then all that a ship of the bundle has to pass (below) |
| `InputLog::apply` | returns what it dropped, input by input, with the reason (`player::input::Dropped`) |
| `InputLog::check` | whether this peer can go on with a tick at all (below) |
| `fault.rs`, `try_step` (wasm: `step`) | the second line: a place that meets what it cannot do notes it and goes on harmlessly; the tick is then void, and the world is given back as it was |

## Refused in mid-room

An input is applied whole or not at all, and everything it brings is judged before any of it is written:

| what | the error natively | in wasm | afterwards |
|---|---|---|---|
| **one input**: the engine does not support it, it has a number or a list past the limits below, it brings a ship with a wëap that is not ported, or TS itself does not let its ship in | none. `InputLog::apply` -> `Ok(Vec<Dropped>)`, a row for each: tick, peer, seq, place in the record, kind, ship, reason | the call returns 0; `dropped_count()`, and `dropped()` as JSON | the room is as if it had not been sent; the rest of its record, and everybody else's, is applied. Every peer drops the same |
| **this peer's** own error: its bundle lacks a ship that an input brings or the template for it, has let go of it (the record was confirmed for an earlier tick), or the relay set the room to what the engine cannot follow | `InputLog::apply` -> `Err(String)`; `InputLog::check` asks without applying | `apply_recorded`, `apply_player_records` return 1; `check_player_records` asks | none of the tick's inputs are applied. The others go on, so this peer must not: it gets what is missing, or joins anew |
| what is no log | `InputLog::from_json` -> `Err(String)` | `load_inputs` returns 1, reason in `last_str` | the log before it stays; the names it brought are taken back (`Data::forget_after`) |
| a tick that cannot be done | `try_step(w, data, &before)` -> `Err(String)` | `step()` returns 1 | the world is as before the tick's inputs |
| a snapshot between a tick's inputs and its step (it would hold half a tick) | does not arise: `World::snapshot` asserts it | `snapshot` returns 1; it trapped before | nothing done; `step` or `restore` first |
| a bundle | `load_bundle` -> `Err(String)` | returns 1 | the engine that was there stays |
| a bad call (no bundle, an unknown snapshot slot, a tick past the log, no memory) | does not arise | returns 1, or null from `alloc` (which every call takes) | nothing done |

`tests/refused.rs` plays an input of every kind that is dropped, a refused log and a void tick, goes on, goes
back and plays again, beside a room that never saw them. The scenes `drop_*` and `ts_refusal` do it against TS:
a scene lists what is to be dropped and why, TS plays without those inputs (`ts_harness/dropped.mjs`), and
`nova_sim refusals` plays any log beside itself without what it drops, state by state.
`ts_harness/wasm_refusals.mjs` does it through the wasm exports, and then calls every export
there is, in thousands of random orders with whatever a caller might pass: none traps, and
the instance runs its next room as a new one would. A *malformed*
input that still reads as one (a target nobody has, a NaN heading, a peer who is not
here) does what TS does with it, mostly nothing. One that does not (no `kind`, an unknown
action, a word where a number belongs) is dropped as above; no room sends those.

### `try_step` is the only entry point for a live room

Natively that is `sim::try_step`, with the snapshot the room holds anyway (what it took
after the last tick, or restored). The bare step is called `sim::step_raw`, and is for
benchmarks and tests.

### What the caller does

**Every record goes through TS's wire codec first** (`SimulationInputType`), the peer's own as well as what the others send and what
a late joiner catches up with. TS does so for every record that reaches a room: `decodeWire` for what comes over the wire,
`inputThroughWire` in `SimulationBridgeHost.schedule` for the peer's own (#295). The engine counts on it for what TS never sees: a field of another type
(a `captureShip.escort` that is no boolean, a list that is none, a heading that is no number). It does not guess what TS would have made of
one: that input is refused by name and falls (`tests/refused.rs`). A field that is `null` counts as absent, as `JSON.stringify` and the codec
have it.

**A dropped input**: nothing for the room, which steps on. The pilot should hear of it: a ship that was dropped has left its old
room already and must go back to where it came from, and a set string must not be sent again for ever. A rollback plays the
tick again and gives the same rows; (peer, seq, input) tells them apart, for a tick may change on the way.

**An error of `check` or `apply`** is this peer's alone (above). Asking again gives the same answer.
`check` may be asked at any time, as soon as the log is read.

**A void tick** (`Err` of `try_step`): once more, without its inputs. The world is as before the
inputs, so that is only another `try_step` (wasm: `step`).

- It succeeds: the inputs were at fault, and the room goes on without them. Played again after a
  rollback, the tick is asked afresh, with its inputs: from the same state the answer is the same.
- It is void too: the state before the tick is the cause, and every further try meets it again.
  - **The state or the inputs may still change** (a client that predicts, a server that still takes late
    inputs): the caller holds before that tick, keeps its snapshots, and plays on from the next
    rollback or late input. A guess that fails says nothing about the room.
  - **They cannot change any more** (every input up to that tick is confirmed): the room is **over**. The
    caller stops it and says why (the error). Every peer comes to the same end, for it depends on the
    same state and inputs.

The error does not say which of the two it was; only the second try does. Both are played by two peers
in `tests/rooms.rs` (`a_void_tick_by_the_rule`), and so is a void tick on a guessed timeline that is then rolled back, with a
dropped input before it, behind it or in the same tick (`a_void_tick_that_is_rolled_back`).

### What a refusal depends on

A peer that joined late loaded another bundle: the room as it was then. If it took an input
that another drops, they would part. So an input is dropped for what it is and brings, judged by the game data, and never for
how full anything is: what a pilot collects goes into lists that grow (below). In this order:

1. A record of more than 2048 inputs or 4 MiB: whole, as one row of kind `record`. (The relay lets none through.)
2. What does not read, or is past a limit.
3. TS's own rule (`insertRefusal`: the uuid is somebody else's, or the ship says it is another pilot's). TS drops
   that ship alone, so nothing else falls: a mission is accepted without it.
4. The engine's own: the ship cannot be loaded, or mounts what is not ported. A mission's acceptance falls whole. With a pilot's
   ship falls what the **same record** has for it behind it, keys, orders and escorts, each with a row that names the
   ship (`because_of`); what comes before it was meant for the ship that was there.

Not reported is what TS passes over with no more than a line in the console: a `removeEntity` of what is not its sender's or not there, and a
`removePeer`, `roomSeed`, `roomRules` or `roomSpeed` that is not the relay's (`communication/simulation_input.ts:828` to `:892`; `reportRefusal` is
called for ships alone, `:632` and `:773`). They do nothing here either (scene `odd_senders`).

What the relay sets (`roomSeed`, `roomRules`, `roomSpeed`, `removePeer`) is never dropped: this peer stops, if it
cannot follow.

**An unfit ship.** What an input brings is read from the record itself as the log is read (`player::arrival`): decoded as TS decodes it
(`wire.rs`; `nova_sim wire` against TS), loaded by the parsers of a ship of genesis, its derived half made, and asked all that such a ship is
asked. Nothing in it hangs on the bundle's ships or on who is in the room, so every peer finds the same. One that fails is no fault of the room: the input
that brings it is dropped when its tick comes, with that reason. What is wrong with the room itself, a përs' gift that is not ported included,
refuses the bundle, also while no pilot is there.
Such a ship may name somebody nobody here has: a leader who left, a pilot yet to come, a fighter of a peer unknown.
In TS that is a string like any other, and here a uuid no entity has. So may a ship of genesis, whom somebody may have left.

**A shïp nobody can fly** (its record cannot be read, or it mounts or bays what is not ported) refuses no room by being in the data:
the reason is kept with it (`Data::hull_support`), and only the input that brings it is dropped (`scenes/drop_hull.json`).

**Two entities under one uuid** in `genesis`: refused. TS's `EntityMap.set` puts the second in the place of the first,
so its room would have one ship fewer than its bundle says. No honest room writes such a bundle: it is made from a map
that has each uuid once.

**A mission's ship whose uuid is there already**, or comes twice, is TS's to judge, and Rust does the same whatever the bundle lists: a started
ship that is there is skipped, and the rest of the input is applied; an accepted one takes the place of its pilot's own of that uuid.
One that TS cannot decode is left out with a row of kind `missionShip`, and the rest is applied (scenes `mission_ship_*`).

**Missing here, or missing for everybody.** The bundle's `gameData` has every oütf, wëap, shïp and gövt of the game data, used or not
(`scene_world.mjs` `makeBundle`). So an id that is not in it is in no peer's: the input is **dropped**, by all alike, or played by all as TS plays it (the next paragraph). Nothing else of a bundle is
asked about a ship that comes, so nothing can be missing for this peer alone. (The bundle's `added` and `missionShips` are for the check against TS, and
`nova_sim derive` alone reads them.) A **damaged** bundle must not turn into a drop: one without a table of `rules.limits`, or half of a spawner's template
does not load at all (`scene::check_complete`), and `tests/records.rs` takes each field away once: it does not load, or no input is another's for it.

**What a save names and the data lack.** A pilot may open a save that was made with a plug-in which is gone or has changed. `ts_harness/missing_ids.mjs` puts such an id
into every field of a save that can have one, opens it by the client's own code and plays what the client sends (`--check`, in `tiny.sh`; it fails too when `SaveData` gets a field of which it says nothing).

| in the save | the client | the room |
|---|---|---|
| the pilot's shïp, oütfs, hired shïps | refuses to open, and says what is missing; "Load Anyway" leaves them out | never sees them |
| an escort's shïp | the same (#511); "Load Anyway" lets the escort go, with the fighters it has out | never sees it |
| an escort's oütf, or the oütf of its rounds (`ammoStock`) | the same (#511); "Load Anyway" takes it off the escort, whose wëaps are then made anew from what it has left | never sees it |
| an oütf that a wëap makes of itself (`<wëap>:builtInWeapon`, `:builtInAmmo`), the pilot's or an escort's, whose wëap is there while no shïp of the data names the oütf | lets it pass: TS makes such an oütf whenever it is asked for one | played as in TS: the engine makes these itself as it reads the tables (`GameTables::made_from`; scene `built_in_outfits`). See below |
| the system; an escort's jump | puts the pilot elsewhere; ends the jump | never sees them |
| ships of a mission whose düde is gone | sends none; the mission goes on | played as in TS |
| junk, missions and their cargo, cröns, dominated stellars, calls for help, stored ships, notices, strings owed | sends them | played as in TS |
| legal records, ränks | sends them | kept, and nothing asks for them |
| an escort's upgrade; a fighter's bay and its oütf | sends them | kept, as in TS. A fighter docks in such a bay, and a lost one is refunded (`refundFighter`), where an oütf that the data have is still its round (scene `missing_docks`) |
| a wëap in an escort's or a fighter's WeaponsState | makes all its wëaps anew from its oütfs, without a word (#511, `withoutStaleEscortWeapons`): nothing that the player owns is lost | never sees it. (One that comes all the same never fires, and whoever has it is never "out of rounds": scenes `missing_ids`, `missing_fight`) |
| a wëap that is there, but was another then, or of a client that did not write its `reach` yet | sends it | reaches as far as the save says, as in TS, and has the rounds and the `fireGroup` that the save says, or none. (The reach counts once the escort fights by itself, its pilot gone: scenes `missing_fight`, `missing_fights`) |
| an escort's gövt | sends it, but no save has one: a hired ship is made without, a captured one loses its own | **refused**, in the same form |
| the selected secondary | is not in a save | each such wëap is told by its own id, as in TS, though none fires (scene `missing_secondaries`) |

A save of an older client brings no other kind of id: its migrations (`save_migrations.ts`) only fill in what is not there, and turn the old records per gövt into those per system.
An id that nobody names any more is freed (`Data::lacking`).

**Who can still bring an oütf that the data lack.** The refusal stands ("An escort carries an outfit that isn't in this game's data", the ids behind it in brackets; `tests/refused.rs` `what_the_data_lack`): TS flies such a ship without a shield, and it never moves. That is filed as a bug of the game and not copied.
But since #511 no client sends one that the data really lack. Not from a save: every way into the game goes through `preparePlayerStart`. Not an older client, whose escort another pilot would then see, or a joiner get in a baseline: the server lets in only its own build (`version_handshake.ts` `shouldAdmitClient`, also none that names no build),
and a room has one set of data (`rollback_relay.ts` `checkData`). What is left are the oütfs that a wëap makes of itself, and those are played.

**Who has an oütf that a wëap makes of itself, which no shïp of the data is sold with.** An escort hired or captured in a build from before the rounds of a wëap went to the oütf whose rounds it fires
(4abcb0d05): the client mends that for the pilot's own shïp and the stored ones (`save_built_in_ammo.ts`), and leaves the escorts' as they are. A pilot imported from a file of the original that says more wëaps, or rounds, than the
oütfs account for (`original_pilot_import.ts`). Whoever flew with a plug-in that has changed since. And who boards one of these. The tables name only what a shïp is sold with (`game_tables.ts`), and would grow by a tenth and more with all of them; so the
engine puts the two of each wëap behind the data's own (`add_made_outfits`), without a word in the tables. What a wëap's state says of its rounds is made for every set of oütfs that feed it, before there is a room; the sets with one of these in it are made
when somebody brings one (`outfits::bring`, `Data::mixed`), and stay until the room is gone, or go with the record if that is refused. Brought is also what a fighter of a bay says that it is (`ammoOutfit`): its carrier has it once it is back.
What an escort was left with (`ammoStock`) is not: only a port loads by it, and sends the ship anew. A room holds `MAX_MIXED` such sets, of all its wëaps together, whoever they are of: who brings one oütf more is refused, by name; nobody else is.
The number only grows, until the room is loaded anew: what somebody brought stays when they have left, so after many different supplies in one long room a ship can be refused though nobody there has such an oütf any more. That is accepted.
So this refusal hangs on who was there before, and one engine may refuse what another plays that came later. Nobody has to agree on it: an engine that refuses what TypeScript plays gives the room over to TypeScript, and the server is TypeScript.
`missing_ids.mjs` has five cases, `many_pilots.mjs --built-in` whole rooms.

**Text that is no value.** Each input of a log is read by itself. One with half a surrogate pair or a number past every f64
(`1e400`) falls alone; one nested deeper than 64 takes its record along, as the relay would. Of these only an infinite number crosses the
wire (Avro carries a double as it is): TS applies it, and here it is a number past the limits like 1e300, dropped by every peer. Whoever hands
the records to the engine must write it as `1e400`, for `JSON.stringify` makes it `null`, which is another input. Half a surrogate pair is
U+FFFD once it has crossed, and TS runs its own inputs through the wire as well.

**One place where TS makes half a pair itself, and Rust does not: a known difference.** `applyCaptureShip` takes over the prize's name with `name.slice(0, 255)` (`boarding_plugin.ts`,
`CAPTURED_NAME_READ_LENGTH`), in UTF-16 units. If the 255th is the first half of a character of two units, TS keeps that half ("A\ud83d"), and Rust, whose text has no halves, ends before it ("A"). The two differ from the tick
of the capture, in `PlayerNames.ship`. TS does not carry its own half through a baseline either (it is U+FFFD behind it), so the cure belongs there; nothing is changed here (the hub's ruling). To see it:
`DIGEST_EVERY=1 parity.sh ts_harness/repro/capture_name_boundary.json <dir>`: the digests part at tick 2, the traces do not. It lies there and not in `scenes/`, whose scenes must all match. No other name is cut so: `player_names.ts` cuts by characters.

**A text that is empty, a number that is 0.** TS often asks a text or a number whether it is there (`if (target)`, `mass || 1`), and `''` and 0 are not. `ts_harness/truth_tests.mjs` lists every such place by TS's own type checker:
239 in the simulation and what it shares with the client, 45 of them on numbers, 182 on texts, 10 on values of any type and 2 lists that are sifted so. The 45 were compared with Rust one by one: all alike (a mass, an acceleration, a blast, a knockback, a burst, a
date's step, a mission's pay of 0 or NaN go the same way). Of the texts those that name an entity differed in one thing: nobody could *name* `""`, but a ship could *be* called so, by a record that no client sends, and its shots then had an owner here and none in TS. Now a ship `""` is
refused like one that names such a one (`scene::check_names_said`): only the input that brings it falls, and what depends on it. **TS takes it: a known difference**, and one line to take back (`vec![uuid]` there).
So is a ship that says that it is `""`'s: its `Owner` or `Source`, a `PlayerEscort`'s player or parent, a `MissionShipComponent`'s owner. A fighter with the `Owner` `""` turned to `""` when it came home, and from then on no baseline of the room was taken. (To take back: `whose`, there.)
The texts of the data are tried in rooms. `fuzz_data.mjs --empty` empties any text or number of any record; `--every-text` goes through all text fields there are (123 in the synthetic data), each emptied in every record that has it. What TS counts as none and Rust did not: a stellar's gövt where somebody offers it a bribe (and only there: an NPC that looks for a port asks for null),
and an oütf's `ammoFor`. A gövt `""` of a system, a düde or a ränk and a mask `""` are refused at load. No data file brings an empty id: novaparse gives a gövt's whole id (`nova:128`) or null, in TS as in Rust.

**A record may name anything of the room.** An accept that says that a stellar, a rock, a shot, the asteroid field or another pilot's ship made the offer marks that thing (`ShipOfferSpentComponent`), in TS as here; no client sends one. So each of them may have the mark, in a snapshot, in what the display's
room is loaded with, and in what a joiner gets. The short way by which a snapshot writes and reads a shot is taken only for one that has nothing else than a shot has by itself (`snapshot.rs`, `OF_A_SHOT`). `many_pilots.mjs --anything` draws such records.

**What is a part of the system stays: a known difference.** A stellar, the asteroid field, the spawner, the singleton: what `PlayerData::fixtures` holds. An input that would take one away or put something in its place is dropped whole (`world_input::not_of_the_system`: "…, a part of the system"): an accept whose fate is `replace`
gives no mission, no money and no ship either. TS does it (of the singleton it throws in the middle, so what came before is done), and a joiner later met a room without a stellar that somebody had bribed, and was refused. The records that can take an entity away or replace it, and what each asks: `removeEntity` and the accept with `replace`, and an `addEntity` of the server's or the host's, ask this test. A `removeEntity` of a pilot's TS drops as well (`mayActOn`): there the engine is not alone.
An `addEntity` or a mission's ship of a player is dropped by TS too if the uuid is held by what is not theirs, as a part of the system never is. The others can only reach ships: `captureShip`, a boarding that puts a fighter in a bay, the sale or release of an escort, an accept that moves the pilot to another system, and `removePeer`.
A real client's accept names only a ship: `presentShipOffer` (`ship_mission_offer_plugin.ts`), the only place that sends a fate, returns before it asks if the target has no `PersComponent`, and only the spawner gives that, to the ship it makes.

**A beam without width, and a number without a least.** SAT calls such a beam and a circle touching if the circle stands straight beside the beam's end, to within a rounding, however far off: TS's answer is then what the box of the turned beam says, and
Rust, which took a circle round the beam instead, met them (`collision/find.rs`, `THIN`; case 5365 of `collision_diff.mjs 20000 47600 --shapes` as it was). In a room it changes nothing: a rock is the only thing with a circle to be hit, and what a beam hits
is reckoned anew from its line (`beam_collision_system_at`). And an inertialess ship that brakes takes from its target speed all but a rounding of it in each tick, down to 5e-324, which stays: so no number is refused for being small. Wasm and native reckon
with such numbers alike, as IEEE 754 has it (scene `least_speed`). A number past 2^53 is still refused: TS has none, but where a client sends one, and then the record is dropped.

**An edge too short to have a side: a known difference that no data can bring.** The quick test of two hulls (`collision/narrow.rs`, `reaches_in_raw`) takes the inward side of an edge from the points at rest and asks how far the other hull lies
within it. Turned, the two ends are rounded, and an edge that is hardly longer than that rounding has any direction; then Rust may say that two hulls are apart that TS says just touch. TS (SAT.js) asks for no inward side. Case 23596 of
`collision_diff.mjs 30000 9818 --shapes` was one, with two points 1e-12 px apart: TS says they touch, Rust not. `ts_harness/short_edge.mjs` has it as it was, and measures the longest edge for which the two differ, by hulls made for it
(20,000 pairs for each size, two that overlap by next to nothing):

| size of the hull | 100 px | 600 px | 2048 px | 32,767 px | 65,535 px |
|---|---|---|---|---|---|
| longest edge that went wrong | 1.3e-8 px | 6.9e-7 px | 7.0e-6 px | 7.7e-4 px | 1.9e-3 px |

Where an edge can come from, and its shortest length that is not 0 (equal points are dropped by both, and drawn by the test):

- **A sprite's hull: 1 px.** novaparse traces the corners of pixels, centres them (half pixels), and simplifies and cuts into convex parts only by choosing among those points. The engine mirrors y, turns the order round and drops equal points; nothing is
  scaled. The hull that stands for a missing one has edges of 2 px.
- **A beam: 1 px.** Its width and length are 16-bit whole numbers of the wëap. The hull is made once of these (`makeBeamHull`, `Hull::beam`) and stays for the beam's life, in TS as in Rust: it does not shrink as the beam decays, and is not cut at what the beam
  hits (that changes what is drawn, and whom it damages).
- **The square of a fighter's way home: 102 px.** `2 * (25.5 + tons * 0.037)`, with tons of 0 or more. A blast is a circle, which has no edge.
- **A joiner's bundle: what TS made of the data.** The load does not look for short edges; it takes the hulls that the host's TS made, which are the above. A baseline brings no points of its own: a ship's hull goes by its number, and one that comes with its
  points is refused.

So five powers of ten lie between in a hull of 2048 px, and five hundred times in the largest that 16 bits can say. `collision_diff.mjs` therefore draws no two unequal points closer than 1e-3 px (`ts_harness/min_edge.mjs`), and says so if a sheet of the data has any.

**No count over the room refuses anything.** Limits are for one record, or one entity. These had one and have none now, as their numbers are 32 bits wide:
kinds of cargo, peers, entrants, stellars that pilots' lists name, states of wëaps; and in the bundle the entries of `genesis.entities`,
`statics` and `order`. What is still counted in 16 bits is the game data's (wëaps, oütfs, shïps, gövts, systems,
përs, and the names of the system's own entities), checked once as the bundle loads.

**What the engine refuses alone, and who looks.** Everything above that TS takes is a refusal of Rust's alone. The checks that take such an input from TS too would hide one that should not be. `many_check.mjs` did: it let any reason pass. Now
`ts_harness/refused_alone.mjs` decides. In a room of what real clients send, nothing may be refused by Rust alone. In one made with `--values` or `--anything` (its `made_with`) only what stands on the list there may: something put
in the place of a part of the system; a name that is empty; a ship under an id that the room gives to its shots; an accept that has no mission, with which TS does nothing either; and a wing's `carried` or `joining` that is `false`, where TS has `true` or nothing. What falls with
such a ship goes by the ship's reason. Each is counted, and `tiny.sh` prints the counts when all is well. Plant 619 refuses something that clients do send.
Whose refusal it is, the engine says itself (`alone`), and TS is asked too: `run_scene.mjs` writes down each input that TS drops, by TS's own words (`ts_drops.jsonl`). At a tick where the engine alone refuses something it first gives TS all of the tick's inputs, and goes back by TS's own rollback.
`many_check.mjs` then compares the two, input by input (`notAsTsSays`, plants 723 and 724). It found one at once: a pilot who would take a part of the system away is refused by TS as well, for it is not theirs; the engine called that its own refusal, and a session would have left for TS without need.

Two more had the hole. `kept_rooms.mjs` took the engine's own digests in the place of TS's in a room with ships turned away; now TS's hash stays, and only the list of those turned away is mixed in behind it, as the engine does. What the engine drops
must be what the room's list has. `fuzz_data.mjs` let any refusal of changed data pass; now `refused_data.mjs` has the reasons: the scene is of an earlier stage, which has not what the data ask for (never in the last stage, which is a real room's), and, where texts
were emptied, a gövt or a mask that is `""`. No data file brings these two: novaparse gives a gövt that is not there as null and a mask as a number. The engine writes out 200 reasons and counts the rest; there the script takes the things it has named out of the room and asks again, until it has them all.
The limit of the engine's own on how many of a wëap one oütf gives (PROGRESS.md) is on that list too.

**The key `escorts` is refused in any stage**, with the other keys of its input: a known difference that no client brings about. The client's panel of the escorts keeps that key to itself (`display/escort_panel.ts`, `filter`: "The simulation has no use for it"), and
TS's simulation reads it nowhere.

### Nothing is lost in silence

A component the engine does not read must not vanish: the room would load, and part from TS's at its first step. So
every component of every ship in a bundle (genesis, and the `derived` half of the templates of
spawns and fighters; the `provided` halves, `added` and `missionShips` are read by `nova_sim derive` alone, with the same check), and of every ship in a
record, once TS's codec has left out what it does not know, is one of two (`known.rs`):

- **read**, to the last value: what the entity as loaded holds is written by the digest's own encoder, or, for what the digest leaves out, by
  `known::unhashed`, and must be all that the bundle says, or the field is on the list of those that a reader takes in (`READ`).
- **refused**: everything else, by its name; what the engine has never heard of too.

The exceptions are lists, each entry with its reason and with what fails if the reason does not hold:

- `PASSES`: what may be said and is not read. That no tick of TS reads it, `ts_harness/unread.mjs` proves in every scene, with a trap on each
  such field, or with nonsense in its place; and it breaks each reason once (a tick that does read it) and must notice.
- `STEPPED`: what the harness gives of a template's ship as TS had it after its first step, and what the engine makes itself in that step. A named scene
  differs if it does not (plants 248 to 255).

`tests/known.rs` changes every value of every component of a bundle's ships, puts unknown fields beside them, and holds the two lists to
exactly what is needed: a value that passes without being on a list fails, as does an entry that nothing needs. There is no
"harmless" component any more: `ShipControl` is in no bundle and is refused, and a `TargetIndexComponent` is compared.

Lost before, and refused now: `DisabledComponent.hulk`,
`JumpSequence.vanish`, and any unknown component of a ship that is no pilot's.
`ts_harness/refusal_names.mjs` fails if TS has a component that is in no group; `ts_harness/component_sweep.mjs` puts every one of them
on every kind of ship and wants it held or refused, and plays numbers as `-0` in both engines.

**-0** is a number like any other: a client sends it (a starting record of 0 negated for a hostile system), and TS keeps the sign in
what it stores and adds to. The loader takes it wherever TS does, legal records are held as f64, and a control bit of `-0` is bit 0, as in
a JS `Set`. `scenes/fresh_pilot.json`; a new pilot as the client makes one: `ts_harness/repro/fresh_pilot.mjs`.

### Nothing stays behind

An undone tick leaves nothing behind, in the world or beside it, and what one room met is
no business of the next. So what a tick writes outside its state is the room's too:
`World::fault` (what it could not do) and `World::outbox` (events for the display). Neither
is in a snapshot or a digest: `try_step` takes both back, a restore clears the fault, a new
room starts with neither. The thread-locals that are left, each read through:

| thread-local | why it can hold nothing of a tick or a room |
|---|---|
| `fault::NOTE` | the way from a place without a `World` to `World::fault`, within one call: emptied as each call begins and ends |
| `npc.rs` `HIT_FACTS` | facts of the drain it is in. **It did leak**: what one room's drain knew was still there for the next room's inputs, and after a restore. Forgotten now before a tick's inputs as well |
| `combat.rs` pending locks | emptied within the step |
| guidance, prey, proximity, decoy caches and the scratch lists | cleared, or filled anew, by the call that uses them |
| memos of pure functions (`MEMO`) | the same whoever asks |
| the template counter | gives each sheet a number of its own, also across rooms |
| the profiler's | times only |

`tests/rooms.rs` runs two rooms by turns on one thread, one of which fails every tick, and
each comes out as it does alone.

In wasm the exported `step()` *is* the safe one, and nothing else is there to call:
`step_raw` exists only in a build with the feature `raw_step`, which the benchmark scripts
ask for. The engine knows itself which snapshot is the way back: the one the caller took or
restored since the last step. Only if there is none does it take one of its own, before the
tick's first input; so a rollback loop pays for no second snapshot, and a caller who takes
none is still safe.

Cost in a client's loop (inputs, step, snapshot; every 10 ticks back by 10 and again;
`nova_sim stepcost`, `bench/step_cost.mjs`): 12 instructions a tick natively, of 45 thousand
to 1.9 million (0.03% at 10 ships, 0.001% at 110). In wasm none: as many, within 0.3%, as
the raw step and its caller's look at the result.

## The audit

(a) data can reach it, (b) an input can, (c) nothing can.

| place | class | what |
|---|---|---|
| `math.rs` normalize, `npc.rs` (a ship at rest slowed to a negative top speed) | a, b | TS throws "Divide by zero" too: the top speed is now at least 0 (below); a void tick behind it |
| `player/outfits.rs`, `player/cargo.rs`, `missions/*`, `hail.rs`, `nav.rs`, `own_fleet.rs`, `groups.rs` SubCounts, `encounters.rs` Demanders (a table is full) | a, b | bounded at load by `limits.rs`; a void tick if that were wrong |
| `collision/hull.rs`, `template.rs` (frame outside the sheet, zero-length range, NaN angle) | a | refused at load (`check_frames`, `intake`) |
| `combat.rs` (a wëap without animation frames, a sheet without hulls), `beams.rs` (no `rules.beams`) | a | refused by `scene::check_weapons`, whoever mounts it: at load, or as the input that brings the ship comes. A void tick behind it |
| `bays.rs` `fire` (the fighter is not in the data, or its shïp cannot be read) | a | the same check; a void tick behind it |
| `bays.rs`, `travel.rs`, `spawn.rs`, `escorts.rs`, `ai2/steer.rs` (no ShipPhysics) | a | refused at load; found by the sweep in a bay's fighter, which was a template then |
| `player/ship.rs` `choose_target_system` (a negative target index) | a | refused at load; found by reading: it needs a key press |
| `npc.rs` unported modes, `travel.rs` arrival, `asteroids.rs`, `player_escorts/pool.rs`, `player_escorts/mod.rs` | a | refused at load, a void tick behind it |
| `inputs.rs` (a frame for more ships than there are, a target out of range) | b | refused in `from_json` |
| `providers.rs`, `ship.rs`, `cloak.rs`, `ionization.rs` ("a ship inserted mid-run") | c | `derive`, which leaves nothing out, and the genesis checks |
| `spawn.rs` `provide_spawned_at` | c | ships come from templates, or from missions, whose shïp and gövt must match one |
| `snapshot.rs`, `groups.rs` "corrupt snapshot", "inside a step" | c | snapshots never leave the process; only the engine writes them, between steps |
| `digest/`, `trace.rs`, `world.rs` "components of another kind" | c | the engine's own encoders and `Kind`s; no value of the data picks the branch |
| `narrow.rs`, `hull.rs`, `data.rs`, `player/input.rs`, `player/mod.rs`, `combat.rs` drain, `npc.rs` "ai2 mode" (`unreachable!`) | c | arms of an enum whose value was matched just before |
| `reputation.rs` penalty overflow | c | each factor is bounded at load: 256 bits hold the product |
| `unwrap` / `expect` in ticks (376) | c | read one by one: a group or component the same function has just asked for; `player` and `npc` parts, required at genesis and of every template |
| slice indexes (1854 per clippy) | c | read by group: entity indexes from `kinds` or `index_of` (nothing is compacted inside a step), interned ids into tables built with them, `slots[..n]` with `n` checked where it grows, loop counters. Not read one by one: the sweeps cover the rest |
| integer `/` and `%` (14) | c | constant divisors, or a list's length + 1 |

## Tables that grow in flight

A table the data does not bound, or not by a small number, is a list that moves whole into a pool of
the `World` when it outgrows its inline size (`spill.rs`, `DESIGN_CAPS.md`): kinds of oütf and wëap aboard, cargo, a prize's
rounds, special ships, dominated stellars, a route and a jump's hops, set strings owed, who demands tribute, escorts
on a payroll. No bundle and no input is refused for how full they are.

The few small ones that are left are bounded by the data. `limits.rs` has the bound of each in its
header, and its `check` asks at load what the data alone can add to any ship there is or can be:
bombs aboard, submunition chains, bribes and haggles, gate arrivals.

So no limit depends on how long a room has lived, on how its inputs were cut into logs, or
on how often a log was read again. What a room has done before counts only while it is still
there: 400 ticks of hails, 100 missions and 100 kinds of cargo that come and go, one log a
tick, with rollbacks and reloads, are taken in full (`tests/rooms.rs`). Other things that
grew with a room's age, and do not limit it now:

| what | now |
|---|---|
| a record's `tick` | records are kept by tick, only the ticks that have some; any u64 |
| `idCounter`, a u32 | starts over after 2^32 ids (TS counts on: the digests differ from there) |
| insertion orders in a snapshot, which held steps up to 2^32 | larger ones follow in full |
| names, peers, missions and uuids that inputs bring | numbered, and used again once nothing names them (`unused.rs`, `DESIGN_CAPS.md` 11): bounded by who is there. A caller that never calls `forget_unused` pays with memory only |

## Counts and sizes

Each is checked before anything is allocated or looped over.

| field | limit |
|---|---|
| any number of a bundle or an input, at most | 2^53 |
| entries of a list or a record | 65 535 |
| inputs in a record; its size | 2048; 4 MiB (the relay's own) |
| special ships one input brings | 1024 |
| stops of a route; stellars a pilot dominates | 4096 |
| röid `fragmentCount` | 256 |
| röid `yieldQuantity` | 1024 |
| pieces one röid can be in at once, all of them broken again and again | 1024 |
| boxes from it and its pieces | 16 384 |
| how many times over they break into other kinds | 64 |
| pieces at a time of one whose pieces come to be its own kind again | 16 |
| röids and boxes there are at once (in flight: a void tick) | 65 536 |
| röids of the field, and all their pieces | 1024, 32 768 |
| wëap `submunitions[].count` | 1024 |
| kinds of them | 16 |
| of a wëap or oütf aboard a ship that comes in or is in the data; of an oütf by one input | 100 000 |
| of either aboard a ship of the room itself, which several inputs can have given it | none |
| shots at one pull of a trigger (in flight: a void tick) | 10 000 000 |
| mounts one oütf gives | 64 |
| of an oütf in a përs' grant | 32 767 |
| a flët's escorts, all its groups together | 1024 |
| `dateDelta`, a date's fields | 1 000 000 days |
| `idCounter` | 2^32 - 1 |
| `fixedDeltaMs` | 1000 |
| rlëD: pixels of a frame | 2^22 |
| rlëD: pixels of a sheet | 2^27 |
| rlëD: frames | 4096 |
| ship caps | none: compared, never allocated |

Every limit of the table above, but for `idCounter` and the röids and boxes there are at once (which
are the room's, not the data's), is above everything
`ts_harness/limits_survey.mjs` finds in the stock data and with the plug-ins here installed; the
figures stay in the git-ignored `rust/out/limits/`. It fails if a real value is over a limit.
Of the tables that grow in flight it measures what the data says of them:

| table | above |
|---|---|
| submunition chains (8), bombs (8), bribes and haggles (16) | every wëap, all bombs, every system |

Gate arrivals are bounded by time, whatever the data.

With `--rooms <nova_sim> <an older one>` it also puts every real hull into rooms whose bundle
holds every record there is: every stock hull loads and runs, and nothing installed is refused that `05b34408` took (what is refused has a feature not ported).

Röids that break into several of their own kind grow for as long as somebody shoots. TS
plays that, and so does `scenes/fuse_fragments.json`: they load, a few pieces at a time.
Nothing is dropped where TS would keep it: a tick that would go past 65 536 röids and boxes
is void, and so is every one after it, in a room that would long have stood still in TS.
What only other kinds come of is bounded at load, in all.

TS has none of these limits: it would try, and run out of memory or time.

**The 71 GB** came from the engine, not the test harness:
`encounters.asteroids.*.fragmentCount` = 1 000 000 000 in the scene `asteroid_mining`.
The first rock to break added a billion rocks, one by one. To reproduce, without
that limit and under a memory cap only:
`NOPANIC_DIR=<dir> NOPANIC_CASES=all NOPANIC_ONLY="fragmentCount a billion" cargo test --release -p sim --test broken`.
`yieldQuantity` and `submunitions[].count` did the same; a record's `tick` asked
for 24 GB in one allocation, when a log was a list by tick.

## The test

`crates/sim/tests/broken.rs` breaks one field of a good synthetic bundle or input log
at a time (missing, null, zero, negative, huge, wrong type, dangling, empty, longer,
another's) and wants an `Err`, or 300 ticks (900 where the play is late) with snapshots and a restore. Each case
runs in a child process with its own memory and time limit, so a runaway one is a
failure and not an outage; the test proves that on a planted panic, hang and endless
allocation. `crates/scene_hulls/tests/broken.rs` does it to data files.

`cargo test` breaks first what is most likely to matter, each in several bundles: every
component of every kind of ship and template missing; every count at its cap, one over it
and far over it; frames and indices that are not there; lists that outgrow a table; numbers
no tick can reckon with; what makes a wëap exclusive or a bomb, and a ship a hulk. Then a seeded sample of the rest, with every field name in it at
least once. Each component is also taken from every ship that has it at once, so that
one that comes to need it is among them. About 6700 cases, 4 children of at most 200 MB. In every run a tick of 16 is
made void on purpose, and must leave no trace. `NOPANIC_CASES=all` is the long mode.

Does it see what it is for? `ts_harness/plants.mjs` plants faults in a copy of the crates,
one at a time, and runs the tests: ten of an independent reviewer's for this one (two
of them put in a form that still is a fault here), and one for each other check, clamp
and clean-up. Three only ask whether the broken bundles get as far as a robbed npc, a bomb
out of a shot and a wëap that an exclusive one silences. The others are for the comparison of the
whole state in the rollback checks (34: a restore that changes what neither trace nor digest shows) and for
the lists (35 to 54 and 61: one that leaks, has two owners, is cut short, or keeps a place it should give up), which a
scene against TS, `nova_sim lists` or a rollback must catch; for what a ship would lose in silence (55 to 60); and for the sign of 0 (62 to 64). All of them are caught.

Do the two engines agree on what is broken and loads? 160 random numbers and flags of the
game data of eight scenes (0, -1, negated, a half more, fifty times, a million) went
through `parity.sh`: 158 identical in trace, digest and rollback, 2 refused by Rust (a
million of a wëap aboard, over the limit above).

**What it cannot see**: a panic in a *good* bundle that needs a particular play. It
breaks data under a scene's own inputs. Half the bundles with pilots now also run with
random key presses, which finds the negative target index; but nobody presses "fire"
aboard an arriving carrier, or is granted a bay by a përs, unless a scene is built for
it. Two such panics were found by review, not
by this test: the first launch from an arriving pilot's bay, or from a bay oütf a përs
grants, without its fighter in the bundle (the engine now makes every fighter from the game data); and a submunition that leads into a beam or a bay on
a ship that was not there yet. `scene::check_weapons` refuses both now
(`tests/refused.rs`; every way in and every kind: `ts_harness/weapon_refusals.mjs`), and no
void tick is let pass here but the one TS throws on as well.
What covers the class: a load check over everything that *can* get aboard (genesis,
templates, fighters, entrants, mission ships, grants, deltas), not only what is there; the
soaks, whose random ships and play reach such pairs; and `try_step`, which costs the
tick and not the room.

## "Divide by zero": top speed, acceleration and turn rate are at least 0

TS threw this when a ship at rest had a top speed below 0 (oütfs that take speed away),
and turned a moving one round every tick; an acceleration below 0 threw for an escort
holding its place, and a turn rate below 0 turned ships the wrong way. Ruled:
`applyOutfitPhysics` ends with `Math.max(0, ...)` of these three on the finished sum
(main `fd10df99` and `3d226d0c`), and of no other number. Here the same three lines end
`derive_ship_physics`, the one place where the sum is finished: the bundle's
ShipPhysics is checked bit for bit against it, and the providers, bought, granted and
spent oütfs, NPCs and fighters take theirs from it. `scenes/slowed_below_0.json` has them
all, with escorts in formation, holding and landing, and is refused at load without any
one of the three here; it needs an oracle from `3d226d0c` on (before it, TS throws).
What the other numbers do below 0: `ts_harness/repro/negative_outfits.mjs`.

No scene of the test set can reach the throw any more, not even with a negative
`MovementPhysics` in its bundle, which the ship's own physics replace. The void tick
stays behind it as a safety net. In a TS room a throw in a tick leaves the tick half done:
the client logs it and tries again, for ever; the server rebuilds the room from its last
baseline and gives up after three failures.

**One case where TS does not throw.** An inertialess ship without acceleration that has a speed so
small that its square is 0 (below about 1e-162): TS now writes the realigning out in plain numbers
(`inertialessControls`, `movement_plugin.ts`), and 0 times infinity makes the velocity NaN, for good.
Here the tick is void with "Divide by zero". In play no ship was seen at such a speed;
a saved or a sent one would have to bring it.

## TS bugs met

1. The "Divide by zero" above, and what an acceleration or a turn rate below 0 did (fixed on
   main, `fd10df99` and `3d226d0c`).
2. No bound on `fragmentCount`, `yieldQuantity`, a submunition's `count`: a bad plug-in
   takes all memory. A `dateDelta` far past 2^53 never stops counting years.
3. The rlëD reader allocates whatever its header says.

## Cost

User instructions, before (`05b34408`) and after, on the 12 `quick_native` scenes (`nova_sim
memprobe`, steps with a snapshot each; repeatable to 0.001%): the ticks, their log's reading
among them, 0.2 to 0.5% more; loading a bundle 5 to 7% more (1 to 17 million, once). No
check had to stay in a hot loop.
In milliseconds, on bundles of the real data, native and wasm: `bench/load_cost.sh`
(its results stay local).
