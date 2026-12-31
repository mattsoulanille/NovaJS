# One ship derivation for load, spawn and run time

Approved with changes (section 12, the rulings, is worked in below). Built: steps 1
to 3 of section 11. This is "group 2" of `DESIGN_CAPS.md` (branch
`experiment/rust-core-caps`; "CAPS" below), whose lists, dropped inputs and tests
it builds on. The build starts when the hub names the base. Measured on `7d051a4c`, TS oracle `636ebbb2`.
TS paths are under `packages/nova/src/nova_plugin/`, Rust paths under
`rust/crates/sim/src/`.

**[M]** = measured by a throwaway run of the TS engine or the Rust build
(section 9). **[R]** = read in the source only.

## 1. Summary

- Every part a ship gets from TS's derivers and providers depends on its hull
  and its outfits, and on whether a player flies it. AI type and gövt add only
  their own components [M, every hull of the local data that TS can stage].
  So one pure function can replace the per-ship results Rust now reads from the
  bundle.
- Most of that function exists, in two files, and already equals TS on every
  stock hull [M]. What is missing is the replacement of a hull (`rehull`), data
  for hulls the scene did not start with, and a refusal that happens before the
  first write.
- `escortAction` derives nothing, and `refundFighter` almost nothing [M]. TS
  settles a landed upgrade on the client; the ship returns by `addEntity`. The
  real gap there is **`addEntity` of an escort**, which Rust refuses. It is in
  scope.
- Snapshot: one word of flags and `World::turned_away` (section 6.2) are added, one
  field (`PlayerState::arriving`) goes.
- No list that a room can fill has a largest size; the few fixed ones are bounded
  over all data at load. What is left to refuse is what is not ported, and it
  costs one input, not the tick (section 6).

## 2. What TS does

### 2.1 The two halves of a ship

| Half | When | Parts |
|---|---|---|
| **Derived**: `deriveEntityComponents` (`core/entity_factory.ts:90`), to a fixpoint | before the entity enters the world | ShipData, OutfitsState (stock, if absent), ShipPhysics, WeaponsState, Jamming, Repair, Cloak, CloakScanner, Iff |
| **Provided**: `Provide` systems (`nova_ecs/src/provide.ts`) | the entity's first step, each at its place in the system order | in this order [M]: ProjectileFireTime, CollisionVulnurability, Animation, MovementPhysics, Shield, Armor, Fuel, Ionization, IonizationColor, WeaponsComponent, ActiveSecondary*, HitboxHull, TargetIndex; then IsIonized. If absent also MovementState (three PRNG draws), Target, Cargo, PlanetTarget, JumpRoute*; VulnerableToPD and FoldState on hulls that have them |

\* only with ControlledBy. A stat that exists already is kept.

A provider also runs again when a component in its `update` list is
**reassigned** in a world. An in-place edit runs nothing, hence `outfitsEdited`
(`ship/outfit_edits.ts:46`).

### 2.2 An outfit change by an input record [M]

| Moment | What happens |
|---|---|
| record applied | Outfits edited in place. If one is a weapon, ammunition or a jammer, or a capability crosses zero, OutfitsState is reassigned and its change event queued. Otherwise only ShipPhysics is refreshed, at once |
| head of the step, before any step system | ShipPhysics, WeaponsState, Jamming, Cloak, CloakScanner, Iff, Repair derived again. Every `firing` flag becomes false, also with the key held |
| the step | runs on the new WeaponsState with the **old** WeaponsComponent (reload, burst, exit index) |
| after the step systems | WeaponsComponent becomes empty: that event was queued behind StepEvent |
| next step | WeaponsSystem creates blank entries |

Shield, armor, fuel, cloak activity and ionization stay; the stats are clamped
to their new bounds during the step [R]. A ship that loses its cloak **while
cloaked** stays cloaked, and stops paying fuel for it [M, for the five ticks
watched].

**A capability crossing zero** [M]:

| Change | Event | Then |
|---|---|---|
| none -> 1 or 1 -> none by a record | at the head of the step | as in the table |
| 1 -> 2 by a record | none | ShipPhysics refreshed at once |
| 0 -> 1 by `refundFighter`, the round itself giving the capability | at the head of the step | as in the table |
| the last such round is **fired** | queued by WeaponsSystem in mid-step | the rest of the step sees the old parts; behind the step systems all seven are derived again and WeaponsComponent is emptied, **in the same tick**, so the shot's own reload is forgotten |

The last row is also the order of a grant made while the step's own events are
handled (a boarded përs) [R]: both resets land in one tick, after the step.

### 2.3 Path 1: `captureShip` without `escort`

`encounters/boarding_plugin.ts:1815` `applyCaptureShip`, `:1633`
`tradePlacesWithCaptain`. All of it happens while the record is applied.

1. Return with nothing changed unless the boarding session says `succeeded`, the
   target is capturable, both hulls are known and both ships have a MovementState.
2. Outfits: the pilot's persistent ones (oütf flag 0x0004) are added to the
   prize's, in the pilot's order, and leave the old ship. Zero counts are dropped.
3. New hull = `rehullShip` (2.5) of the prize's class. Its position, velocity and
   rotation are the prize's, its target is none, its name is the record's, and
   its hold keeps only `mission:` cargo. Then derive.
4. Its shield, armor and fuel are the prize's, clamped; armor below the disable
   threshold becomes the repaired value.
5. If the pilot has fewer than 6 capped escorts, the old hull becomes a new NPC
   under the **prize's** uuid: old outfits, empty hold, formation, `captured`
   marker with its rounds, and the pilot's old shield, armor and fuel. Otherwise
   the prize is deleted [M: with 5 capped escorts the old hull becomes the
   sixth; with 6 it is gone, and the pilot still gets the new hull].
6. Hostility toward the prize is cleared and its wing let go (no formation, each
   its own firing group [M]), then the hull is set, then the escort is set or the
   prize deleted.
7. The record's set string effects run on the new hull.

`entities.set` on a live uuid keeps its place in the iteration order and emits
no DeleteEvent. At the cap the deleted prize does emit one, queued while the
record is applied, so TargetRemoved runs ahead of the step [M].

### 2.4 Paths 2 and 3

| Record | What TS does | Derivation |
|---|---|---|
| `escortAction` (`escorts/escort_action.ts:419`) | edits the PlayerEscort's `deal`, or releases the escort: PlayerEscort, orders, formation, firing group go, and its AI departs. The flock behind it loses only its PlayerEscort and keeps its formation on the released ship | none [M] |
| `refundFighter` (`escorts/bay_plugin.ts:292`) | one round back to the first supplying outfit, up to capacity. That outfit must have an entry, but a count of 0 is enough (firing the last round leaves 0, a record's edit removes the entry) | ShipPhysics refresh at once; the event of 2.2 only if a capability crosses zero [M] |
| the same two, refused: not the player's escort, sale of a hired one, upgrade to another class than the shïp names; full bay, no bay, no entry for the round | nothing changes and no event is queued | none [M] |
| landed upgrade | the client swaps the class (`escort_action.ts:349`), then `addEntity` at lift-off | the normal two halves |
| `outfitsDelta` (`missions/mission_accept.ts:692`) | after credits, date, bits, ranks, records and cargo: edit, then 2.2 | as 2.2 |
| `shipChange` (`missions/mission_ship_change.ts:362`) | after `outfitsDelta`: `rehullShip` with the outfits aboard now, derive, set; then name, system move, mission ships. Arrives with full stats | both halves |

**`outfitsDelta` with a hull change in one record** [M]: the change event finds
its target by uuid when it is handled, so it runs on the **new** hull. That hull
gets its WeaponsComponent from the provider and loses it again at the end of the
same tick. Both paths behave so, and Rust must too.

### 2.5 What a new hull keeps (`rehullShip`, `mission_ship_change.ts:269`)

| | Components |
|---|---|
| **Kept** | ControlledBy, MultiplayerData, credits, cargo, control bits, ranks, records, rating, date, missions and their notices, crons, payroll, names, paint, StrictPlay, TurretAim, NoRespawn, SystemVisit, bribes, haggles with stellars, domination and owed strings, ReinforcementCalls, contraband mark, stored ships; MovementState, Target, PlanetTarget, JumpRoute, Jump, GateArrival, BombFuses |
| **Derived anew** | the whole of 2.1 |
| **Gone, provided blank** | reload and barrel state, ActiveSecondary, TargetIndex, ionization, ProjectileFireTime |
| **Gone** | held keys (ShipControlState) [M], analog steering, Autopilot, Boarding, active cloak, Disabled, FoldState, DamageAttribution, AggressionComponent, SentHail, fuel and mercy haggles, EscortOrders, HyperspaceArrival |

Between the record and the first step the new hull has no weapons clock,
hitbox, animation or active secondary (and after `shipChange` no stats).
ShipControlEvent handlers see that state, and later records of the tick too.

## 3. Where Rust takes a result instead

| Place | Taken from the bundle | After |
|---|---|---|
| genesis: `ship.rs` `parse_genesis`, `player/outfits.rs` `check_genesis` | components; four kinds already checked | loaded as now (a running ship is not fresh), checked by the one derivation |
| `spawn.rs` `parse_template`, `provide_spawned_at` | `spawnTemplates` derived + provided | `derive` + `provide` |
| `bays.rs` `load`, `fire`, `provide_fighter_at` | `fighterTemplates` derived + provided | same |
| `player/world_input.rs` `provide_added` | `added[].provided` | `provide`; `added[].derived` stays, it is the decoded payload |
| `missions/input.rs` `load_ships`, `insert_ship` | `missionShips` | the payload stays, the rest goes |
| `player/outfits.rs` `outfits_changed` | already derives | calls `derive` |
| `npc.rs` `load_reach`, `note_reach`; `bays.rs` `load_reach` | wëap reach, from ships met | one table over all wëaps |

## 4. The Rust derivation

New module `systems/derive.rs`:

```rust
/// deriveEntityComponents. Pure.
fn derive(hull: u32, outfits: &[(u16, f64)], data: &Data) -> Derived;
/// The first step's providers, each part only if absent.
fn provide_at(w: &mut World, data: &Data, i: usize);
/// rehullShip: takes what is kept out of the ship at `i` (section 4.1). The
/// caller must `write` or `release` the result, at once.
#[must_use]
fn rehull(w: &mut World, i: usize, hull: u32, outfits: Counts) -> NewShip;
/// Whether all that this input brings is ported. Asks the input and the game
/// data, never the room.
fn supported(input: &Input, data: &Data) -> Result<(), Vec<Reason>>;
/// The one reader (6.4), step 5: an entity as the serializer or a wire codec
/// writes it. What is not there stays not there. All reasons, not the first.
fn read_entity(ent: &Value, data: &mut Data) -> Result<NewEntity, Vec<Reason>>;
```

- `read_entity` does not know who asks: a load fails on a reason, a record drops the
  input. `NewEntity` is an enum over the kinds of entity. Group 2 builds `Ship` and the
  room's kinds that are read today; `Projectile`, `Beam` and `Blast` answer with
  a reason until the step of `DESIGN_BASELINE.md` fills them in.

- `Derived` holds ShipPhysics, the entries of WeaponsState, Jamming and the four
  capabilities. It owns nothing of the pool; whoever writes it `set`s the ship's
  own WeaponsState list to the entries.
  The bodies are today's `derive_ship_physics`, `derive_capabilities`,
  `derive_weapons_state` and `derive_jamming`, moved and not copied.
- `provide_at` replaces the three `provide_*_at` functions in the
  `head_providers` pass. It asks for **each part by itself** and not once for
  MovementPhysics, so the marker `arriving` is not needed. A ship that came in the
  very tick a baseline was taken in lacks twelve of them, and one that is
  read from a baseline later on has some and lacks others (`DESIGN_BASELINE.md` 3.2).
- The provider **places** in the step do not change. Parts that TS provides later
  (WeaponsComponent, HitboxHull, ActiveSecondary) are set early today; step 2
  checks that no system between the two places reads them.
- `rehull` destructures `Components` and every group **without `..`**. A new
  field then fails to compile until someone decides whether it is kept.
- Lists outside the groups follow the same table: the row of `World::pilots` kept;
  `aggression`, `haggles` and `control_ticks` entries of that uuid dropped.
- Writing uses `World::insert`, which keeps the place of a live uuid. It also
  frees the old groups **and drops the pilot's row**, so all that is kept is taken
  out before (section 4.1).
- **The clocks follow by wëap, not by place.** `WeaponsLocal`'s slot `i` belongs to
  `WeaponsState`'s slot `i`, and `weapons_system` only makes the two equally long.
  TS keys the old clocks by wëap id. Today both are made anew behind the step, so
  nothing shows. After a change by an input the step runs on the new wëaps and the
  old clocks (2.2): with a wëap gone from the middle, each one behind it would get
  its neighbour's reload. So `outfits_changed` puts the clocks in the new order by
  wëap id; a new wëap gets an `absent` one. [R]

**The event loop ahead of the step** (`player/mod.rs:435`) has no case for
`OutfitsChanged` and panics on it. **Nothing that loads today reaches it.** The
only events a record can queue are `InputControl`, `SystemMove` and `Delete`:

- `missions/input.rs` `effects` refuses at load every `outfitsDelta` whose oütf is
  a weapon, ammunition, a jammer, a bomb or gives a capability, which includes
  every oütf that would reassign the loadout; and every `shipChange`.
  `captureShip` without `escort` is refused too. (Until step 4; the last two until steps 6 and 7.)
- `apply_effects` does not call `outfits::edited` at all, so even an edit that
  got past the loader would queue nothing.
- The callers of `edited` (përs grant, plunder) run from the step's handlers, and
  their event lands behind StepEvent.

Shown by the unit tests in `missions/input.rs` and by
`ts_harness/input_event_reach.mjs` (every synthetic oütf in every record kind that
carries outfits). Step 4 calls `edited` from records, so the loop must handle the
event from then on, in queue order with `InputControl` and `SystemMove`.
`WeaponsChanged` then lands behind the step's own events, as in TS.

### 4.1 Who owns the lists

A list (CAPS 3) is inline or whole in the pool, and is not `Copy`. Each has one
owner at any time: a group of a ship in the room, or a `NewShip` for the few lines
between taking and writing. Three ways to pass one on:

- **move**: `take` it from the old group, put it in the new one; the pool is not
  touched;
- **duplicate**: from the pool of a World or of `Data` that stays (`added`, mission
  ships, templates) into the room's. Never a move: a replay needs the original again;
- **release**: the owner goes. `World::insert`, `remove_at` and the group's own
  `release` do it; nobody else.

| List of | `outfitsDelta` | hull swap (`shipChange`) | capture, pilot's hull | capture, old hull as escort |
|---|---|---|---|---|
| oütfs | edited in place | moved, zero counts dropped | the **prize's** list moved without zero counts; the pilot's persistent kinds added, in place if there already, else at the end | the **pilot's** list moved, without the persistent kinds and zero counts |
| WeaponsState | `set` from `derive`, same owner | made new; the old one released | the same | the same |
| WeaponsLocal | put in order by wëap; emptied behind the step | released; empty from the provider | the same | the same |
| cargo | edited in place | moved | the pilot's moved, all but `mission:` kinds removed | new and empty; the prize's released |
| route, hops of a jump, stellars dominated, strings owed, payroll, a mission log's live ships, the row of `World::pilots` | as the effects say | moved | moved | none |
| rounds it came with (`AmmoStock`) | - | none | the prize's, if any, released | made new from its oütfs, sorted by id |

**At the escort cap** the last column does not exist: the pilot's old oütf list is
released once the persistent kinds are read, and the prize goes through
`delete_entity`, which releases what is left of it.

**The order of a capture.** Everything that can end it early (2.3, step 1) comes
before the first take, and `supported` was asked before the input was applied at
all. Then: read stats, positions and the escort count; clear hostility and reassign
the wing (they look at both ships, which are still whole); take the lists of both
ships; derive; write the pilot's hull, then the escort or the deletion. Between
the first take and the last write nothing returns, and nothing is called that
walks the ships. The prize's oütfs and the pilot's cross over, so both are taken
before the first `insert`, which would release them.

An `addEntity` over a live uuid is the same: duplicate the arriving lists, then
`insert`, which releases the old ones.

The pool's own check (CAPS 3.3: it holds exactly the lists in use) runs in debug
after every applied input, not only after the tick: a leak of one input that the
next one hides is found too. A fault in the middle of a swap makes the tick void,
and the restore frees every list.

## 5. Data, and hulls nobody foresaw

Two kinds of hull, judged at two moments:

| Hull | Judged |
|---|---|
| **Can arrive without an input**: spawn tables, fleets, defence and reinforcement fleets, përs, ships of active missions, and the fighters bayed on any of them, recursively | at load. One that is unsupported fails the load |
| **Brought by an input**: `shipChange`, `captureShip`, `addEntity`, ships of a mission accepted in the room, and the fighters bayed on them or on a bay an `outfitsDelta` adds, recursively | when that input's record is judged, before any of the record is applied (section 6) |

**Every way a ship comes into a room** (as built, step 8), and when it is judged. `spawn_npcs`, the fleets and `bays::fire` are all in a step that make one, and each
takes it from a template that was made at load:

| Source | Judged | Where |
|---|---|---|
| ships of genesis or a baseline | at load | `scene::check_weapons` |
| düdes of the system, whatever their weight or `AppearOn` | at load | `spawn::push_template` |
| flëts of the system: the lead, and each kind of escort (the wing) | at load | the same |
| përs, but for one whose chance is 0 (nobody draws him) | at load | the same |
| the reinforcement flët, lead and escorts | at load | the same |
| düdes of the stellars' defence fleets | at load | the same |
| fighters of a bay on any of these, and of a bay on those | at load | `scene::check_mounted` |
| what a përs gives, and the fighters if it is a bay | at load | `limits::check` |
| ships of a mission: accepted, or started by a set string in the middle of play | with the input: the owner's client runs the strings and makes the ships, and its record brings them | `arrival`, `turned_away` |
| a hire, a stored ship, an escort that jumps in, another pilot | with the input (`addEntity`) | the same |
| an upgraded escort, `shipChange`, a mission's change of ship, a bay that `outfitsDelta` brings | with the input | `missions::input`, `own_fleet` |
| `captureShip`, plunder: the prize | never: it flies here already | |
| `captureShip`: the hull that the pilot leaves behind | never. It has flown here, but as a pilot's and not as an NPC. What is new is its AI type, the `inherentAI` of its shïp; the engine flies every one that a file can hold, and a shïp with another number is refused like one that cannot be read, wherever it comes from | `hulls::push`, `own_fleet` |

The first kind is what the bundle's tables and data say and nothing else: not how old the room is, nor what a peer has met. If a hull outside it is asked for in a step after all, the tick
is refused by name (`fault::note`), on every peer alike. `tests/refused.rs` `whatever_comes_by_itself_is_settled_at_load` goes through the sources of the first kind; plants 398 to 409 leave out one each.

So **a step never discovers an unsupported hull**. A room's own table of who may
arrive does not grow by an input. A pilot's loadout does, by a përs' gift or
plunder in the middle of a step. With no largest size there is nothing to count,
and nothing new to judge: the oütfs a përs can give, with the fighters they bay, are
settled at load like its hull, and plunder comes from a ship that was judged.

| Need | Today | Change |
|---|---|---|
| shïp, wëap, oütf, gövt records; hull sheets | all listed ids are in the bundle | none |
| built-in weapon and ammunition outfits (`<wëap>:builtInWeapon`, `:builtInAmmo`), which a shïp can name but the id list lacks | absent; such a hull fails the whole load [M] | add every outfit a shïp's loadout names |
| per-shïp tables (`ship_state`, `ship_ai`, fold rate, frame width, ...) | shïps met | every shïp, at load. Load time and wasm memory are measured on the real data before and after (figures in `rust/out/` only); more than 25% slower or 5 MiB larger goes back to the hub |
| fighters per bay, wëap reach | wëaps mounted | every wëap, at load |
| `bay:` id kinds, ship caps | only if a bay is mounted | whenever the scene has a pilot |
| `weaponOrder` | present | none |

**Support is per hull and per oütf.** Loading every record must not refuse a scene
for a shïp that cannot arrive. What is wrong with a hull or an oütf is kept as a
reason (`hull_support[shïp]`, `outfit_support[oütf]`), with the reasons of its bayed
fighters. Load fails on a reason of a hull of the first kind; an input with one of
the second kind is dropped.

- **One verdict for every role.** A hull is supported or not whether an NPC, an
  escort or a pilot flies it. So a prize, which is in the room already, can never
  be found unsupported as the pilot's hull, and the verdict depends on the game
  data alone, as CAPS 5.1 needs for all peers to drop alike.
- Of `outfitsDelta` only what is **added** is asked. Taking away an oütf that is not
  ported does nothing, as in TS.

**Wëaps have one validator**, `scene::check_mounted` (gap A). `hull_support` and
`outfit_support` store its verdict; this work adds no second check. It follows a
bay to its fighter through the bundle's template today, and will go through the
fighter's shïp.

**Unknown shïp** at run time: `shipChange` warns and keeps the ship, while the
record's other effects apply [M]; `captureShip` changes nothing [R: a prize of
an unknown class cannot be staged]. Rust does
the same. It is TS behaviour, not a refusal.

**Load-time switches** (`ai2.cloaks`, `ai2.split`, `ai2.burners`, `escorts.any`,
`player.any_folds`, `kinds.has_immune_to_player`) say what a scene can contain,
and a new hull can bring any of it. They become one word of flags on `World`:

- **Set at load** from every hull of the first kind, and **turned on** by an
  input's hull or oütf when that input is **applied**, not when it is judged: a
  dropped one turns on nothing. Nothing turns a flag off.
- **In the snapshot.** A restore takes the word back, and the replay turns on what
  its inputs bring. So the word depends only on the timeline, not on an input a
  peer guessed and rolled back.
- **Not in the digest.** Two peers with equal state may hold different words: the
  ship that turned a flag on may be gone, and a peer that joins later loads from
  what is there now. Hashing the word would report a desync that is none, and
  the TS digest has no such field to compare with. Leaving it out hides nothing: a
  flag only chooses between a general and a shorter path that must give the same
  state, and that state is hashed. The rollback check, which compares snapshots
  bit for bit on one peer, does see the word.
- The digest argument rests on both paths agreeing, so that is tested, not
  assumed: every scene and every full-option rollback soak also runs with **all
  flags on**, and must give the same trace and digest.

**A baseline of a room in play** brings hulls, wëaps and shots that are there already.
They count as hulls of the first kind: judged at load, all reasons in one list. The
flags word is set from them as from genesis.

## 6. Inputs that are not supported: check first, then apply

CAPS 5 has the rule and builds the mechanism (`Dropped`, the way through CLI and
wasm). In short: each record is judged whole, then applied; an input that brings
what is not ported is dropped **alone**, with what makes no sense without it; the
others apply, **the step runs**, and the call reports each drop. No limit that
depends on the room is left, and the caller has nothing to restore.

### 6.1 What group 2 adds to it

- **Reasons:** a hull or an oütf without support (section 5), for `shipChange`,
  `captureShip`, `addEntity`, `outfitsDelta` and the ships of a mission.
- **Whole or not at all.** `supported` looks at everything an input names before
  any of it is written: the hull, each oütf added, each ship its effects start. A
  `shipChange` that is dropped takes its record's credits and bits with it, for they
  are one input; the pilot stays in the old hull. A dropped `captureShip` leaves
  prize, boarding session and both ships as they were.
- **Not a drop:** what TS takes and lets do nothing: a shïp the data does not have
  in `shipChange` (its other effects apply), a capture without a session, a full bay,
  an escort that is not the sender's.

No table refuses a new hull any more. Oütfs, wëaps, a prize's rounds and the hops
of a jump spill; `Payroll` too. `Fuses` 8 stays: bounded over all data at load.

Places that note a fault or fail today and become ported cases: `ship.rs:857` (a
round takes a capability across zero: use `edited`), `player/outfits.rs:289` (cloak
bought in flight: gone with the flags), `bays.rs:294` and `scene.rs:902` (no fighter
template: gone).

### 6.2 The pilot and the fleet

With `addEntity` of escorts (step 5) comes the rule of CAPS 5.3, which is built
here and not with the caps: *a ship is dropped if a ship it names as its pilot,
leader, carrier or mission's owner was dropped by the engine.* It carries on down.
**The pilot never falls with an escort**, whatever the pilot's record names.

- **In one record**, whatever the order of the inputs: worked out before anything
  is applied.
- **By the room as it is when the input comes** (`turned_away::judge`): a ship falls only if the one it names is not here at that moment, comes in
  no later input of the record, and was turned away, before or in this record. So who names a ship whose *second* copy is refused comes in, in this
  record and in any later one; who names a ship that the record itself took out before does not. The work goes by the number of names, not
  by its square: 2000 ships in a file, each behind the next, take a few milliseconds (`tests/fleet.rs` `a_long_file_of_ships`), and `each_input_is_judged_by_the_room_as_it_is`
  holds random records against the rule written out plainly.
- **Across records:** `World::turned_away`, rows of (peer, uuid) of ships that are not here, in the order of
  the records that brought them. Only an `addEntity` the engine drops writes one. An `addEntity` of that peer
  that names a row is dropped and gets a row itself; a `refundFighter` for such a
  carrier is dropped.
- **Not only fighters.** Any ship whose escort parent or formation leader is a dropped
  escort falls with it, or it would be an orphan. The client can send one:
  `prepareCarriedEscorts` (`spaceport/landed_escorts.ts:631`) puts each escort back on its
  `PlayerEscort.parent` if that is in the batch, and does not ask for a `BayFighter`.
  The room writes that parent itself, for any ship in formation behind an escort
  (`playerEscortLink`, `escorts/player_escort_plugin.ts:332`). Both ran:
  `ts_harness/repro/follower_of_escort.mjs`, which sets the formation link by hand. No
  way was found by which play makes that link: hires, stored ships, prizes and mission
  ships all follow the pilot, and a prize's wing is let go. A saved pilot can hold one.
- **Rows of a peer end** when a ship of that pilot comes in: for what lies behind that input in its record, not for what lies before
  it; and not if TS or the engine leaves the pilot out. They end with `removePeer` too. One row ends when its ship comes in. Past 2048 of a peer the oldest goes.
- **TS's own refusals write none** (`insertRefusal`): the escorts come in, as in TS.
- It is in the snapshot, in the digest as strings when it is not empty, and in
  what a late joiner gets. The parity bundle comes from TS, which has no such list:
  the bundle gets an optional `turnedAway`, which the harness fills from the engine
  the late joiner joins.
- A row holds a uuid and a peer: the visit of CAPS 11.3 must see both.

**Other inputs that name a dropped ship** are not dropped. They apply, and do what TS does
when the ship is not there. That is not always nothing. Run with `ts_harness/repro/missing_ship_inputs.mjs`
(digest and all serialized components, 60 ticks, against a room without the input; each input
also changes the room when what it names is there):

| Input | When what it names is missing |
|---|---|
| `setTarget` | nothing; a target the pilot already has stays |
| `hail`: `requestAssistance`, `lowerPrice`, `bribe`, `message`, `demandTribute`, `releaseTribute` | nothing |
| `escortAction`: `releaseEscort`, `queueSale`, `cancelSale`, `queueUpgrade`, `cancelUpgrade` | nothing |
| `removeEntity` | nothing |
| `setPlanetTarget` | nothing |
| `autopilot` | **stops an autopilot that is flying**, else nothing |
| `acceptMission`, `offeredBy` | **the mission is accepted**, with its pay; only one that is over at once (`autoAborted`) does nothing |
| `refuseMission`, `offeredBy` | **its effects apply** |
| `refundFighter`, `carrier` | nothing, the round is lost silently; so the engine drops it and reports it |

The other inputs of a client name no ship but act on the sender's own. In a record behind the
one whose pilot was dropped there is none, and then nothing happens, for the inputs above too
(same script), except `removeEntity`: a peer may still take out ships it owns.
For `jettisonCargo`, `captureShip`, `missionSetString`, `stellarSetString` and `nebulaExplored` that rests on
reading: the script sends them, but in its room they do nothing with the ship there either.
In the record that brings the dropped pilot they fall with it (CAPS 5.3).

### 6.3 What an escort brings

- **`FuelHaggle` and `MercyHaggle`** (Maps, player -> entry) of an escort that was
  hailed must be parsed into `World::haggles`, in Map order; today `missions/mod.rs`
  refuses both on a ship that is loaded. An empty `MercyHaggle` is a component too (`TravelState::mercy_haggle`)
  and hashed; an empty `FuelHaggle` is never written by TS. The entries go when the ship
  is replaced or leaves, as today. They hold no times, so nothing is rebased.
- **The other components on that list** (`UNSUPPORTED_GENESIS_MISSIONS`) are gone through
  one by one in step 5 against what `client/fleet_insertion.ts` sends: a carried bay
  fighter has `BayFighterComponent` and `Source`, for one. Each is parsed, or shown
  never to be sent. One that stays unread makes the input a reported drop, never a
  ship without it. [R]
- Its times are rebased as TS does (`rebaseCarriedClock`), those of `NpcComponent` and `ChooseRandomTarget.nextTime` too. `Formation.dockAt` nobody
  writes, in TS either; a ship that says one is refused. **A mission's ship keeps its `CarriedClock`**: TS takes that off what `addEntity`
  brings and off nothing else, so it is state of the ship (`MissionState::clock`). Scene `sent_as_is`.
- **One string, one uuid** (CAPS 11.4). A record may name `bay:x:7` before `x` has a
  bay, and an escort may carry such names from a room it left, of peers never seen
  here. `Data::parse_input_uuid` knows only the kinds there are, so the string becomes
  a plain name; when `x` then gets a bay, the ship it launches has another number for
  the same string. So any string in the form the room mints for a bay
  (`bay:<peer>:<n>`, behind the room's instance prefix if it has one) is a minted
  uuid and gives its kind a number. The peer may itself hold a colon (split at the
  last one); an `n` that is not written as the engine writes it (`07`) or does not
  fit stays a name, which no mint makes. This holds for every reader of a uuid:
  inputs, ships that come in, haggles, `turned_away`.

### 6.4 What an honest pilot comes in with

**A jump's arrival.** The ship leaves the old room in the stage `arriving` of its `JumpSequence`, placed
1000 px and one second of flight from the centre of the new one. In its first step there `JumpSequenceSystem`
(`travel/jump_plugin.ts`, case `'arriving'`) takes the `JumpSequence` off and, if the ship is not inside its own no-jump
zone, sets `HyperspaceArrival {at}`. So **every ordinary jump and multi-jump does it**; only a hull or oütf that enlarges the
zone does not. It is not a provider's work but the ship's own, and the engine's step has it (`travel.rs`).
The refusal comes from the harness's side: `added.provided` is the ship after one TS step, and
`world_input::load` refuses what that step added and `PROVIDED` does not list. Who can bring it: `addEntity` alone, from the pilot's
client (`client/transit.ts`, then `client/fleet_insertion.ts:380`). A genesis or baseline ship that has the component is read.

`ts_harness/repro/honest_arrivals.mjs` lets twelve pilots leave a TS room by jump, wormhole or landing, makes the record with
the client's code, and gives it to the engine (`8bf20504`). It exits with 0 since step 5
(20 pilots by now; its bridge leaves out `ShipControl`, the mark of a peer's own ship, as `simulation_bridge_host.ts` `addEntity` does in a room):

| Reason | Who has it | Today | Step |
|---|---|---|---|
| `HyperspaceArrival` from the first step | every jump but into an enlarged zone | **taken since step 3**, scene `arrive_by_jump` | 3 |
| `ReinforcementCalls` of another system, or of more than one | a pilot who ever set off a gövt's reinforcements elsewhere. It is saved with the pilot, so without it they could enter no other room, ever | **taken since step 5** | 5 |
| `SentHail` to somebody not here | a pilot who sent another pilot a message, then jumped | **taken since step 4**, scene `gone_ships` | 4 |
| `AggressionComponent` | landing with a fight not yet lapsed, then lift-off into the same room (a jump clears it) | **taken since step 4** (`aggression::parse`, of a genesis pilot too), scene `gone_ships` | 4 |
| `DamageAttribution` | every pilot who was ever hit | **taken since step 5** (lost without a word before `c4ae2842`, then refused by name), scene `arrive_hit` | 5 |
| `Boarded` | a pilot who was plundered and left by a gate (a jump and a landing clear it) | the same, same scene | 5 |
| an escort, a hire, a carried fighter | most fleets | **taken since step 5**, scene `arrive_fleet` | 5 |
| **a mission's ship** by `addEntity` (`prepareMissionShips`, at a jump, a lift-off and a gate) | a pilot whose mission has ships here | **taken since step 5**, same scene | 5 |

`DamageAttribution` and `Boarded` were lost because `ai2::finish_load` goes over the genesis and the missions' ships and not over
`added`. Both name somebody of the old room. A genesis or baseline is
read by the same functions, so the middle rows but `AggressionComponent` and the lost ones [R] hold there too.

**So, for every ship a record brings:**

- **One reader**, `read_entity` (4), for genesis, baseline, mission ships and records: it goes over the entity's components in one match. Each is read,
  known to be hashed only, or a reason: for a record a reported drop, for a load a refusal. None is left without a word, nor is a field of one.
- **A part that is not there is not an error** ("genesis ship lacks ..." goes): `provide_at` gives it in the next step.
- **A name of somebody not here is a name**, never a reason (an `autopilot` to a stellar of another system too, refused today): every uuid, in records, genesis and baselines, is read with `Data::input_uuid`, with the
  bays' names of 6.3 and all else the room mints: `<room>:projectile:719`, which `lastShot` names long after the shot is gone, keeps its number.
- **What the first step does is never judged.** `provide_at` makes the provided parts, and the step the rest. `PROVIDED` and
  `added.provided` stay only in the check of section 7, which leaves out what is not a provider's.
- **Mission ships** go through the same door as escorts, with the rule of 6.2 for their owner. Their components are the ones of
  `acceptMission`'s ships, which the engine reads already.

First-step additions seen in these runs: the providers' and `HyperspaceArrival`, nothing else. (A pilot out of a
saved game, and one whose hull was swapped in a hangar, are in the script since step 5.)

**A ship that was changed on the ground brings what it was** (issue #490, found by the review of step 5). No system runs on a docked ship. Before
that issue was fixed in TS (3d3b6168), a client that changed its class or its outfits cleared `WeaponsState` and `ShipPhysics` and left the rest as it was, and TS derives only
what is absent. So all of this is taken as it is sent, and is the ship's own from then on:

| Part | Whose | In the state |
|---|---|---|
| `JammingComponent` of other outfits | **any docked ship, the pilot's own too** | as before; nothing compares it with the outfits any more |
| the entity's name | an escort of another class; a prize that a mission had named | `EscortState::name` |
| `AnimationComponent` of the class it was | an upgraded escort. It folds by that picture (`FoldState`, the flag `FOLDS`) | `EscortState::look` |
| `MovementPhysics` | both | not needed: `EffectiveMovementPhysicsSystem` makes it anew in the first step |

Where a client function changes a ship outside a room, and what it leaves stale. `honest_arrivals.mjs` ran them, by the client's own code, and the ship
has TS's digest at every tick; those with a star also as #490 sends them, without the stale parts. Set strings, crons, map oütfs and `fleet_cargo.ts` were read and not run:

| Function | Stale |
|---|---|
| outfitter, `spaceport.ts` \* | Jamming |
| set strings and crons, `mission_session.ts`; map oütfs, `map_outfit.ts` | Jamming |
| trade-in and sale, `shipyard_rules.ts`, `ship_storage.ts` `hullAfterSale` | Jamming |
| escort deals, `escort_deals.ts` `settleEscortDeals` \* (once, twice, after another landing, before a jump) | name, Animation, Jamming |
| a prize with the name its mission gave it, `encounters/boarding_plugin.ts` `convertToEscort` (in the room) | name |
| `buildShipEntity`, `buildPurchasedShip`, `buildChangedShip`, `buildHullFromRecord`, `buildEscortFromRecord`, hires, a saved game | nothing: a new entity |
| `escort_restock.ts`, `lift_off_repair.ts`, `fleet_cargo.ts` | nothing: they set stats, rounds, cargo |
| `landed_escorts.ts`, `fleet_insertion.ts`, `transit.ts`, `docking.ts`, `lost_transfer.ts` | nothing: Formation, movement, target and jump are written anew |

Scenes `escort_returns` and `prize_names`. Moving over into a prize is step 7.

**A new hull for the pilot** (step 6). By every way of the client's code by which a pilot gets one, the ship is sent *without* some parts and never
with a stale one, before #490 and after it (all in `honest_arrivals.mjs`, with a second room behind most):

| Way | Without |
|---|---|
| on the ground: shipyard, buy and keep, a stored ship, an escort's, a set string's C, E or H; and a saved game | all that is derived or provided, `ShipControlState`, `JumpRoute`, `PlanetTarget`, `Target` (a save: `Fuel` too) |
| the days of a jump or a landing (`advanceEntityDate`), or a string at the lift-off itself: the hull changes under the parts that are there | all that is derived or provided; movement, target, route and jump stay |
| `shipChange` in flight, then any way out | nothing |
| `shipChange` and `moveToSystem` in one record | what the Provide systems give; if the client never heard of it (`departedByMove`), the derived too |
| a prize that becomes the pilot's ship | nothing; the old hull is an escort under the prize's id |

What becomes stale does so later, by a refit of the new hull (above): `JammingComponent`, and

**a `WeaponsState` that its oütfs do not give.** An oütf that is a launcher and its own round (`weapons` and `ammoFor`) is gone with its last shot, and
the wëap stays with the ship until something else changes its oütfs. TS takes the ship so. The engine compared the two and turned the
pilot away; now the state is as it was sent: which wëaps, how many of each, in what order. It asks two things only: the oütfs can be read, and
what the state says *of* a wëap (group, reach) is what the data say. Scene `arrive_spent`; eight cases of the script.

### 6.5 What the survey of real client play adds

Recorded with the tools of section 10 ("Real client play") and played by `8bf20504`: 34 rooms of the real client, 36 of the netcode fuzz
harness (26 seeds and its 9 cases), all on the synthetic set. From its start, a room loads as it is in 9 of 34 and 9 of 36 cases. With what is refused taken out,
**all 70 have TS's digest at every tick**. The rows of 6.4 are the reasons, and two more:

- **A brand-new pilot is refused** (`ts_harness/repro/fresh_pilot.mjs`, exits with 1). chär Status1-4 is negated in the systems of the gövt's
  enemies (`initialRecordsFromGovtStatuses`), and the negative of a status of 0 is `-0`. It crosses the wire and is hashed as `-0`;
  `reputation::parse_genesis` refuses it, for a record is an `i32` here. It comes from there only: a crime's change is a whole number other than 0,
  and a sum that starts at `-0` and changes is no longer `-0` [R]. A saved game has lost it (JSON). So it stands in one
  room, the pilot's first, until that record changes. The `i32` needs a sign for its zero; nothing else reads it.
- **No room in play loads from TS's baseline**, what a late joiner gets: only 3 of 87 loaded as they are. The loader was made for a scene after its
  first tick. Refused are, in order of how often: `lastShot` and other fields that name what is gone; `ShipControlState` (a key held); the
  `RoomSpeed` of a room that ever voted; projectiles and beams in flight; fighters out of their bays; `NpcState.stray*`; ships exploding;
  `ShipOfferSpentComponent`. With them taken out of TS's room too, the other 84 play to the end with TS's digest. The hub ruled that these must load,
  as a step of their own behind group 2: `DESIGN_BASELINE.md`. What it needs of the reader's shape is in 4, 5 and 6.4.

### 6.6 What TypeScript takes and Rust does not

Each is a reported drop of the one ship (`tests/refused.rs` `what_no_client_sends`), and here is why no client can send it:

| What | Why not |
|---|---|
| `ShipData` of another class than `Ship` | `ShipData` is set in one place, `replaceEscortShipClass`, together with `Ship`. Whoever else sets `Ship` makes a new entity, which has no `ShipData` yet |
| `WeaponsState` without `OutfitsState` | the only one who gives a ship a `WeaponsState` is its provider, which reads the outfits. The client changes it (`weapons_state.ts`, `transition_prep.ts`) only where there is one. Nothing takes `OutfitsState` away |
| `ControlledBy` on a hire (with `PlayerEscort`) | it is set on the ship that its pilot flies (`player_start.ts`, `fleet_insertion.ts`, `peer_identity.ts`). A ship with it cannot be captured, and in a swap both hulls are new entities (`swapWithEscort`) |
| `ContrabandScanned` on an escort | the scan marks only ships with legal records, which are pilots' (`contraband_scan.ts`). It goes over to a pilot's new hull, and the old one that becomes an escort is a new entity |
| `TumbleAnimation` on a ship | set on röids, debris, cargo boxes and stellars only |
| `Formation.dockAt` | nobody writes it |
| `PlanetData`, and a shot's or beam's data that exist | set on stellars, shots and beams only. If they do *not* exist the ship does not decode, in TS either |

A number is a number however it is spelled: `-0` is `0` also where a codec wants a literal, as in TS (`movementType`). `1.0` and `1e2` are read as `1` and
`100`; `JSON.stringify` never writes them.

## 7. The templates as a check

- **At load, every scene:** each `spawnTemplates`, `fighterTemplates`, `added` and
  `missionShips` entry must equal `derive` + `provide_at`, bit for bit.
  Exceptions, by name: AI and gövt components; what later systems of that one
  step changed (`spawn.rs` already lists shield and armor), and `HyperspaceArrival` of an entrant (6.4); on a **used** ship,
  the ammunition list of WeaponsState, since a spent round may have left.
- **All hulls and outfits, local:** a new script writes TS's two halves for every
  shïp, stock and as a player's, and for every oütf added to one hull. A CLI
  command compares. Today's functions already pass for all stock hulls in the
  four checked kinds [M]. The provided half is not compared yet.
- **Then the bundle can drop** all four, the spawn keys included (step 8). The harness writes them to
  a side file for the check, so the check is not lost.

**What the check may let pass** (after the review of fe849955): a stat is as derived, or exactly one step's recharge or drain on
from it; a cloak that is on has begun to take the shields; a fighter's top speed is what its bay's throw
leaves (`decayedSpeedCap`) or its own on top of its carrier's (`formationJoinSpeedCap`), to the bit; a point defence gun may have gone on to its next exit. Everything else is compared, for NPCs and
fighters too: `VulnerableToPD`, ionization and its color, every wëap's clock and ammunition, `ProjectileFireTime`. Every ship of the
bundle is compared or told as refused, and the two must add up. `derive_hulls.mjs` counts a refusal as a failure unless its
reason is one of `EXPECTED`; that the engine derives something else is never one.

## 8. State, speed and caches

- Snapshot: plus one word of flags and a list that is nearly always empty
  (`turned_away`), minus one `u16` field; no new component. A spilled list goes with its
  owner. Expected K=60 cost: none, not measured. The gate is the usual A/B at each step, budget 3%.
- Per tick: one test per ship (`physics` present), as today.
- Load: the tables grow from shïps met to all shïps. Measured in step 1, limits in
  section 5.

| Cache | On a ship change |
|---|---|
| hit facts and batched provokes | `npc::forget_hit_facts()` before the first write |
| list pool | section 4.1 |
| `kinds`, `uuid_index` | kept by `World::insert` / `remove_at` |
| `control_ticks` | `forget_tick(uuid)` |
| pose cache | keyed by hull template, frame range and angle, so a new hull has its own entries: nothing [R] |
| point-defence and flock scratch, digest scratch | rebuilt per use: nothing [R] |
| snapshot twins | compared by bits: nothing |

## 9. What was measured

Throwaway scripts outside the repository. Real-data results are only in the
git-ignored `rust/out/derive/`.

| Probe | Result |
|---|---|
| `outfitsDelta` with a weapon; `shipChange`; both; unknown class; `captureShip`; `captureShip` + `outfitsDelta` (synthetic data, component log per system) | the tables of section 2 |
| Iteration order over a replaced hull, both paths | unchanged |
| Bare ship, NPC, two gövts, player, for every hull: derived, and after one step | same but for AI, gövt and player components, the AI's own steering and cloaking, and Fuel of a few plug-in hulls (`playerFuelRegen`) |
| Current Rust load check on every stock hull | passes; four corrupted bundles were each refused |
| Same with plug-ins | passes, except that a scene with a hull that names a built-in outfit does not load (section 5) |
| `escortAction` (release with a flock, sale, upgrade, cancel; three refused cases), `refundFighter` (own ship, escort, count 0; full bay, no bay, no entry), `captureShip` with 5 and 6 capped escorts, a capability crossing zero by record, refund and shot | sections 2.2 to 2.4 |
| Outfit change with fire held, and in the tick of a shot | `ts_harness/repro/` |

| Every input that can name a ship, naming one that is not there; every input of a pilot without a ship | section 6.2, `repro/missing_ship_inputs.mjs` |
| An escort behind an escort that is no fighter: the room's marker, the client's records | section 6.2, `repro/follower_of_escort.mjs` |
| Twelve pilots who left a room of TS by jump, gate and landing, with the client's records, in the engine of `8bf20504`; about 40 components one by one on an entrant | section 6.4, `repro/honest_arrivals.mjs` |

Not measured: `addEntity` of an escort, and `cancelUpgrade`. A few plug-in hulls
name outfits that no file defines; TS cannot stage those either, and they were
left out.

## 10. Proof

**Scenes that fail today**

| Scene | Proves |
|---|---|
| `derive_outfits` | a weapon, ammunition, jammer, bomb and each capability gained and lost by record; fire held across the change; the last round of an outfit that gives a capability |
| `derive_ship_change` | C / E / H shaped records; stronger, weaker, bay and folding hulls; same class; unknown class; with a system move; while jumping, cloaked, ionized |
| `derive_capture` | the swap with room and at the cap; a prize with a wing and shots in flight; persistent and mission items; a prize above and below the disable threshold |
| `derive_same_tick` | control before and after the change in one tick; `outfitsDelta` + `shipChange`; two pilots at once; a shot landing on that tick |
| `drop_ship_change` | a hull that is not ported: its input stays out whole, the others of the record apply |
| `weapons_cross_hull` | the wëap list crosses its inline size both ways by new hulls (`tiny.sh` counts it in the normal build too) |
| `weapons_cross_capture` | the same as pilots move over into prizes; the old hull, under the prize's uuid, crosses the other way |
| `hull_flags`, `hull_call_day` | the first hull of a room that unfolds comes in flight (`sim::flags`); the day of a pilot's last call stays with the pilot |
| `escort_carrier_dies`, `escort_haggle` | a carrier upgraded on the ground is shot down with a fighter out; orders to a wing, and to a ship that a haggle is open with |
| `arrive_spent` | pilots, a hire and a ship of the genesis whose `WeaponsState` is not what their oütfs give (6.4) |
| `escort_actions` | every action kind, refused owners, a released flock |
| `escort_orders_by_hail` (its refunds) | own ship and escort, full bay, bay gone |
| `escort_returns`, `prize_names` | ships that come in with parts of what they were, and as #490 sends them, without; names of missions on prizes (6.4) |
| `arrive_past` | an escort that was haggled with for fuel and for mercy, whose next ask continues where it was |
| `sent_as_is` | `CarriedClock` on a mission's ship; `ChooseRandomTarget` on another room's clock; ships that name no stellar, shot or beam |
| `drop_over` | a ship whose second copy is refused stays, and who flies behind it comes in |
| `weapons_cross` | **the wëap list grows past the inline size and comes back in flight, both ways** (below) |
| `bay_names` | a record targets `bay:x:<n>` before `x` has a bay, and `x` then launches that fighter; the same name on a carried escort; a peer with a colon in its id |

**`weapons_cross`**, asked for by the hub. The engine cannot take a wëap away in
flight before this work, so only here can both ways be tested. Inline is 16; the
synthetic oütfs mount more kinds than that, so no data is needed.

- **Up and down** by each way there is: `outfitsDelta` (+1 and -1; -1 and +1 of
  the same oütf in one tick); `shipChange` with a long list to a hull that goes over
  and back; `captureShip`, where the prize's kinds and the pilot's persistent ones go
  over together and the old hull comes back inline as the escort, and the reverse.
- **State and clocks cross at different times**, and the scene must hold each: at
  the change tick `T` WeaponsState crosses ahead of the step and the clocks follow
  within it; behind the step the clocks are emptied, so they are inline; in `T + 1`
  they cross again.
- **Fire is held and pressed again at `T`**, with some wëaps in mid-reload. The oütf
  taken away stands in the **middle** of the list, so the wëaps behind it move up.
- **Rollback windows** begin at `T - 1`, `T`, `T + 1` and `T + 2` of every crossing and
  end behind it, longer ones span an up and a down; also with the input that crossed
  taken away, and with it coming late.
- Against TS, trace and digest at every tick, native and wasm. A counter of crossings, each way,
  for WeaponsState and for the clocks, outside and inside a window: none may be 0.

Its plants, each of which this scene must catch: the clocks kept by place instead of by wëap; a
list that falls to 16 stays in the pool; the WeaponsState list from before the
change not released; on a capture, a handle copied and not moved.

**The fleet rule's scenes** (CAPS 7) come here with it: `drop_escort`, `drop_pilot`,
`drop_again`, `drop_rejoin`, `drop_late`, `ts_refusal`, the escorts' part of
`drop_rollback` and `drop_missing`, and the escorts of `caps_visitors`; with their
plants. Added by this work: `drop_hull`, an unsupported `shipChange` with pay and a
good input behind it in the same record; `drop_follower`, below; `drop_named`: the inputs of
the table in 6.2 that do nothing, each sent at a dropped escort, against TS in a room where that ship never came, with
a target set before; and an `outfitsDelta` with a bay whose fighter's own
bay holds an unsupported one: reported, nothing of it applied, the rest applied, the step run.

**`drop_follower`**: a dropped escort with a fighter, with a ship behind it that is no
fighter and with a ship behind that one, in one record in both orders and in later records; beside them an escort of the pilot,
which comes in, as does the pilot. One follower names the dropped ship only as its leader, one only
as its parent. Plants: only fighters fall; the leader not looked at; the rule stops
after one step; the pilot falls with the escort.

**Honest arrivals** (6.4), each red before its step:

| Scene | Proves |
|---|---|
| `arrive_by_jump` | entrants in the stage `arriving`: outside the zone, inside an enlarged one, a multi-jump; `hyperjump` held as `repeat` for the next hop, and pressed afresh; rollback windows over the arrival, and the record coming late. The entrant is just built (`steps: 0`), so its first step is the room's |
| `arrive_with_past` | calls of this system, of another, of both, and a new call here; a message to a stranger; who hit and who plundered it, strangers both, then a kill credited in this room; a fight not lapsed after a lift-off |
| `arrive_with_mission_ship` | the pilot, an escort and a mission's ship by `addEntity`; the same with the pilot dropped |
| `ts_harness/repro/honest_arrivals.mjs` | exits with 0, with escorts and mission ships added to it |
| `entrant_components`, a script | each component the serializer knows, alone on a pilot and on an escort: digest as TS, or a reported drop that a list names. A new component in TS fails it |

Plants: the first step's addition judged again; `DamageAttribution` not read on an entrant; calls of another system
left out of the digest; a stranger's name refused.

**The three inputs that still have an effect** when the ship they name is missing (6.2) get a scene each. Each is compared with TS,
trace and digest at every tick, in a room where that ship never came, and has a rollback window over the input:

| Scene | Sends, naming a dropped ship | Must show |
|---|---|---|
| `drop_named_autopilot` | `autopilot`, once while one flies and once while none does | the flying one stops at that tick and the ship coasts on; the other changes nothing; a later one to a real stellar flies |
| `drop_named_accept` | `acceptMission` with it as `offeredBy`: with pay, effects and special ships; with `offeredByFate`; the same again; one that is `autoAborted` | mission, pay, effects and ships are there, once; no ship is marked as having made its offer, held or sent away; the `autoAborted` one changes nothing |
| `drop_named_refuse` | `refuseMission` with it as `offeredBy`, with pay and bits | both apply |

Plants: each of the three dropped with the ship, or ignored because the ship is not there; an `autoAborted` one applied.

**Real client play.** Our scenes hold what we thought of; the most ordinary arrival there is was not among it. So the last test of group 2 is
TS's own clients, recorded and played again. One command does all of it, from a fresh checkout:

```
node rust/ts_harness/survey.mjs --seed 1
```

It builds TS and Rust, records, replays, runs wasm and the rollback checks side by side on `--jobs` cores (6), prints the tables, and exits with 1 if
anything below fails. `--measure`, until group 2 is built: what Rust refuses is told and is no failure; all else is, a feature that never happened too.
`--rooms <dir>` plays recordings again that are there. The seed fixes the netcode harness, the rooms and the pages' draws, not the browsers' clock: no two
recordings are alike, so they are kept.

| `ts_harness/` | What it does |
|---|---|
| `survey.mjs` | the command |
| `record_rooms.mjs` | a Node preload for any process with a server in it. Per room: the records in the order the server's archive applied them, from tick 0; its digest every 60 ticks; its baselines. Nothing in `packages/` is changed |
| `browser_sessions.mjs`, `browser_play.mjs` | whole sessions of the real client in headless browsers, each against its own server: `tour`, `raid`, `work`, `prize`, and on patched data (`play_patches.json`, given to the server in memory) `capture`, `offers` and `fate` |
| `replay_rooms.mjs` | plays each room in TS, which must give the recorded digests, then in Rust from its start and from baselines, digest at every tick. What is refused is taken out of **both** and the room tried again, so one reason does not hide the next; behind a divergence Rust starts again from TS's room. Input by input: what TS did with it (applied, refused, nobody's), the digest right after it and the pilot's keys must be what the engine says of the same input (`--inputs-told`); a reason that is not on the script's list fails, with a row or without. It counts what happens, from the log and TS's own room |
| `report_rooms.mjs` | the tables: how the rooms end, the reasons by rooms and inputs with their steps, how often each feature occurs, the checks |

To pass, at the end of step 7:

- **Every start of every room has TS's digest at every tick with nothing taken out**, or its reason is on a list in the
  script, each with why it stays. The list is to be empty but for hulls and wëaps that are not ported, of which the synthetic set has none. (Baselines
  taken in mid-play join with their own step, which comes before the final test; at the end of group 2 itself it runs with `--baselines 0`.)
- **No feature in the report's list counts 0**: jumps, over several systems at once too, gates, landings, lift-offs, hails, a boarding, a capture either way, a
  mission taken in flight, one refused, a mission's own ship, a ship destroyed, a change of speed, a peer gone; and escort play, below. A kind of
  session counts only if the log shows that it happened. A jump out counts from the ship's run-up, `via` included: a real client is gone from the
  room some ticks before the room would come to `FinishJumpEvent`, so no log ever has one; the scenes have it.
- **Every start in wasm**, digest at every tick against native.
- **Every start with rollback**: native, and in wasm with each record given late (`--rollback-many`), through the ring of snapshots (`--rollback-ring`), and
  plainly. The end must be the same. Rollbacks and late records are counted, and neither may be 0.
- A room that fails is kept as a file, and reduced to a scene or a repro.

**Escort play.** Nothing of it runs in Rust today: every escort is taken out, of TS's room too. How the test shows that it is right once
they load:

1. *Nothing taken out* is the claim. The digest has every hashed part of every escort, its orders and its movement, at every tick, against a room that the
   real client drove. An escort that stood in the wrong place, or missed an order by a tick, parts it.
2. *It happened*, counted in TS's own room, tick by tick, none 0: an escort that comes with its pilot by jump, by gate and by lift-off; hired, captured,
   a fighter, a mission's ship; each of the five orders **given while an escort is there to hear it**; a fighter launched, and docked; an escort hit,
   and lost; one that leaves with its pilot.
3. *Late too*: the orders are records, so the rollback modes give them late, and the escorts' answer is played again.
4. *The harness can fail*: three plants, each must be caught by a recording and not only by a scene: an order applied a tick late; the slot of an escort one off; the
   parent of a fighter left out.

The dialog's sale and upgrade of an escort, and a lost fighter's refund, need prices and losses that a session does not bring about for sure. The scene
`escort_orders_by_hail` has them; the report counts them, and does not fail on them.

After steps 3 and 5 it runs as a measure, not a gate: the rows of those steps must be gone from the report.

**As a measure, today** [M]: `--seed 1 --measure` from a fresh clone, 21 min on 6 cores (12 recording, 1 replaying, 8 checks). It passes; without
`--measure` it cannot yet.

| | From the start of the room | From a baseline in mid-play |
|---|---|---|
| real clients in browsers | 34 rooms: 10 match as they are, 24 once the refused is taken out of both | 25: 0 and 25 |
| the netcode fuzz harness | 36 rooms: 8 and 28 | 63: 1 and 62 |

No room parts from TS once the refused is out, all reasons have a step in this design or in `DESIGN_BASELINE.md`, but one that only the fuzz harness makes (a ship
without `DeathAIComponent`). Wasm has the native digest at every tick, and the four rollback checks pass, for 158 of 158 starts: 50,525 rollbacks in the two that roll back
all the way, 29,242 records late. That covers a room *without* what was taken out, escorts above all; 19 starts had nothing taken out.

Nothing on the list counts 0 but the dialog's sales and upgrades and the refund. The sessions are played, not scripted to the tick: a pilot is shot down
now and then and a step fails, and a run can come out with a feature at 0. That is a failure of the recording, told as such; another run or seed is the answer.

A drop turns on no flag. A load test per source of the first kind (section 5) shows
that its unsupported hull fails the load.

**Three checks of the caps work are used by every scene and soak here:**

| Check | What it is for here |
|---|---|
| the whole state compared after every rollback, not only the digest | the flags word and what is hashed nowhere (held keys, TargetIndex) |
| the build with tiny inline sizes, all scenes again, same trace and digest as the normal build | every swap, capture, refund and spawn crosses, templates and escorts too, not only the ships of `weapons_cross` |
| the pool holds exactly the lists in use | section 4.1, after every input |

The tiny build and the all-flags-on runs are independent of each other; one run has both.

**Soak:** `--ship-changes` in `ai_soak.mjs` (records with any oütf, any class, and
captures of the boarded hulk), combined with `--missions`, `--player-escorts`,
`--bays` and `--rollback`. A coverage script counts swaps, crossings each way, drops and
changes inside a rollback window; zero of any fails the run. All of it runs again with all flags on.

**Mutants:** WeaponsComponent emptied at once instead of after the step; `firing`
kept; the change event dropped when the hull changes; persistent outfits prepended;
the hull appended to the order instead of kept in place; Autopilot or held keys
carried; the aggression list kept; armor below the threshold not repaired; the
escort counted after the prize leaves; `forget_hit_facts` left out; a flag not
turned on; the flags left out of the snapshot; a bayed fighter not judged; the judging done after
the first write; a flag turned on by a dropped input; the pilot's row of `World::pilots` lost in
the swap; a carried haggle not read; a bay's name read as a plain one.

## 11. Build order

Each step is one reviewable commit set, with full parity, rollback and K=60 A/B.

1. `derive.rs`: move the four functions. Tables for all shïps and wëaps with load
   time and memory before and after, support reasons on gap A's validator, the
   flags word in the snapshot with the all-on runs. No behaviour change.
2. `provide_at`, the template check in every scene, the all-hulls script. Still
   no behaviour change.
3. Switch spawn, fighters, `added` and mission ships to it. Drop `arriving`, and with it the judging of an
   entrant's first step (6.4): `arrive_by_jump`.
4. The new reasons for a drop; `outfitsDelta` with any oütf; the pre-step event; the
   clocks by wëap. `weapons_cross`, its `outfitsDelta` part.
5. `escortAction`, `refundFighter`, and `addEntity` of an escort: haggles, names of
   bays, the fleet rule with `turned_away` and its scenes; mission ships by `addEntity`; the one reader
   and the rest of 6.4, with its scenes. **At its end the ship is read
   from the record itself** (`derive`, `provide_at` and the record's own components), no
   longer from the bundle's `added`, which a live room does not have; `added` moves to the side-file
   check. With it comes what CAPS 11.6 asks:
   - reading a log again adds nothing, in any table: equal entries of `calls` and
     `carried` are shared, `added` belongs to the input;
   - a refused log leaves nothing behind: `forget_after` takes back every table;
   - a test for each: every fixture scene's log read four times, and logs refused
     at their last record, all table lengths compared. The tables are listed in one
     place, by a pattern without `..`, so a new one cannot be missed.
6. `rehull` and `shipChange`; their part of `weapons_cross`.
7. `captureShip` without `escort`; the last part of `weapons_cross`.
8. Slim the bundle, with the side-file check kept; README and PROGRESS.
9. **Names used again, group 2's part** (CAPS 11). The caps work builds mark and free and
   applies it to every table there is then. Here it is extended to what this work changes or adds:
   `added`, `calls` and `carried` as read from records, and the visit of `turned_away` (6.2).
   `caps_visitors` gets escorts: hires, a carrier with its fighters, some dropped. Plants: a
   `turned_away` row not visited; a `carried` entry still in use freed.

| Risk | Answer |
|---|---|
| a field carried or dropped wrongly | no `..` in `rehull`; the digest sees every registered component; unregistered ones (held keys, TargetIndex) have scenes |
| the general path differs from the shorter one | found by the all-on runs of step 1, before anything depends on it |
| something reads a part between record and first step | `derive_same_tick`; TS's queries skip such ships, so each handler must test for absence |
| a fighter docks between the emptying of the clocks and the next look at the wëaps | gap A's `WeaponsLocal::entry` (`14b0ab33`) makes the one entry TS makes; a scene in step 4 docks one in that gap |
| a list leaks or gets a second owner in a swap | no `Copy`, section 4.1's order, the pool check after every input |
| the base moves | the build starts on the real list type and the drops of `experiment/rust-core-caps`, not on its prototype, whose lists are `Copy` |

**As built, steps 1 to 3:**

- A shïp whose record cannot be read refuses what brings it, by the reason in
  `Data::hull_support`, and no longer the room. Which input that is, is asked in step 4 on.
- `provide_at` has the providers that ask only for a ship. The others are at TS's own places
  (`WeaponsComponentProvider`, hull, cargo, fold and route were copied from the templates before).
- The templates lost their `provided` half in the engine, and an `added` ship too. `derive_check.rs` reads it.
- **Merged with the refusal per input** (`d511f397`): an entrant or a mission's ship whose shïp is refused is a dropped input (`drop_hull`).
  Nothing in the world names an entrant by its number any more (`arriving`), so one goes with its record.

**As built, step 4:**

- Any oütf in an `outfitsDelta`; `outfits::edited` decides as TS does whether the loadout is derived again, for
  records, rounds, bombs and docked fighters alike. What brings an oütf that is not ported is a dropped input
  (`drop_outfits`), and one to be taken away is not asked.
- `Event::OutfitsChanged` of an input is handled ahead of the step, its `WeaponsChanged` behind it. In between the clocks go
  with their wëaps (`outfits_changed`), as TS's Map keeps them by id; a wëap that is new has none (`absent`).
- The fighters of every bay in the data are made from the data. The bundle has the order of each shïp's stock
  (`outfitOrder`), without which the digest of a launched fighter would differ. The template TS made is compared as a whole.
- **What only a bundle lacks is an error of the bundle:** a sprite sheet its records name, or the room's limits for beams and
  submunitions, refuse it at load (`scene::check_whole`). They were drops for a moment, which other peers would not have made.
  A bay without a fighter template is nothing any more.
- `hull_support` is why a shïp may not come at all, `stock_support` why not with what it is sold with. An entrant or a mission's ship brings
  its own oütfs, and is asked only the first.
- Scenes: `derive_outfits`, `weapons_cross` (its wëap list crosses both ways in the run and in every kind of rollback; `tiny.sh` counts it in the normal build too),
  `bay_names`, `drop_outfits`. The soaks take wëaps, rounds, bays and cloaks away in flight, so `list_soak.mjs` has no exception for the wëap lists.
- **A genesis may name a ship that has left** (`scene::SAID`, scene `gone_ships`). In TypeScript such an id is a plain string, cleared when
  its reader next looks, or never, and a ship can leave after its reader's turn in the tick. All of these can therefore hold one:

  | where | who clears it |
  |---|---|
  | `NpcState.aggressor`, `.reachedAggressor` | the next decision, `npc_decision.ts:566` |
  | `.boardTarget`, `.scanTarget`, `.scanSatOn`, `.mineTarget`, `.destination`, `.laneEnd` | the next decision that reads them (its mode) |
  | `.scanLast`, `DamageAttribution`, `Boarded.boarder`, `SentHail.to` | nobody: a record of what was |
  | `AggressionComponent` | its 30 s run out |
  | `FormationComponent.leader`, `EscortCommand.target`, `AssistingComponent.client`, `MovementState.turnTo`, a wëap's `target` and `lastShot` | the next step's reader |
  | `FiringGroup.group` | nobody: the group outlives its leader |
  | `StellarDefender`, `DefenseFleet.demanders`, `ReinforcementCall` | the fleet's system; the call as it arrives |
  | `JumpSequence.follows`, `Boarding.target`, `Autopilot.target`, `PlanetTarget` | their systems; the leader or the hulk may be gone since |

  Each keeps its id through load, digest and snapshot, and if a pilot comes back under his old uuid he is the one meant.
  The harness makes a genesis by one step of TS, which clears some of these at once. The scene sets those behind that step
  (`atGenesis`): `JumpSequence.follows`, `Autopilot.target`, `EscortCommand.named`, a wëap's `lastShot`.
- **An entrant is told by what its record sends**, not by its uuid and place alone: `added` rows carry `entity`, compared as those
  of `missionShips` are (`intake::same`). Another ship is this peer's `Err`, nothing of the tick applied and no row. Step 5 reads the
  record itself, and the comparison goes with the rows.
- Left for step 5: names of bays for pilots of whom the bundle does not know.

**As built, step 5:**

- **What a fight left on a pilot's ship** (`DamageAttribution`, `Boarded`) is read by `ai2::load_extra`, for genesis, missions' ships and
  entrants alike. The names in it are mostly of the room the pilot left: `scene::know_the_gone` makes what any of `SAID` says known for the
  load, and what nobody has then is freed again. A log read in pieces does the same with every piece.
- **The ship is read from the record itself** (`player::arrival`), an `addEntity`'s and a mission's alike: `wire::decode` does what TS's serializer
  does, the parsers of a genesis ship load it, `derive_rest` gives it each part of `deriveEntityComponents` that it is without, and it is asked all that such a
  ship is asked. What the Provide systems add is its first step's. An input owns its ship, and it goes with the record.
  - The codecs are data: `wire_shapes.json`, taken from TS's own io-ts codecs by `ts_harness/wire_shapes.mjs`, which also breaks thousands of entities in every way
    and holds the engine's reading against TS's (`--try`, in `tiny.sh`). A component without a codec is left out, as in TS; one that does not
    decode takes its input along.
  - A codec may ask whether the data have what an id names, and TS then leaves the ship out (of a mission that ship alone; the mission is accepted). For what no
    ship of the engine has, stellars and röids, the bundle brings the ids alone: **`otherIds`** `{Planet, planet, asteroid, asteroidDebris}` (the last three: whose
    animation there is). Whoever makes the bundle in a client must write it; a room with pilots does not load without.
  - **Nothing about a ship can be missing for this peer alone** any more: `unfit.rs`, `pieces.rs`, the comparison of a record's ship with the bundle's, and the
    `Err` for a ship that the bundle lacks are gone. A bundle needs neither `added` nor `missionShips` to be played; `nova_sim derive` compares them with what the engine reads, by the
    text of the whole state.
  - ai2's three test components (`ChooseRandomTarget`, `Follow`, `ShootAllWeapons`) are read of an entrant too.
- **A log leaves nothing behind that it should not** (CAPS 11.6): `forget_after` goes over one list of all tables (`Data::tables`; a new kind of number does not compile
  without a place in it); `tests/interned.rs`.
- **Ships that come late.** `late_log.mjs` and `stale_fuzz.mjs` let every record come late, an `addEntity` of a pilot or a fleet and an accepted mission
  with ships too: a record owns its ships, so none has to be there from the start. `random_room.mjs` (missions) makes pilots who come in with a fleet, in one record, ahead of
  it or in later ones, and again; `tiny.sh` plays its rooms against TS and with their records late. Plant 306 (a late ship doesn't make
  the snapshots after it stale) is seen by `stale_fuzz.mjs` alone: traces, digests, lists, all rollback runs and `late_log.mjs` miss it.
- **Who falls with whom** (6.2): `player::turned_away`; scenes `drop_fleet`, `drop_follower`, `drop_named*`, `drop_rejoin`, `drop_again`, and `tests/fleet.rs` for a late joiner.
  Orders and refunds: `escort_orders_by_hail`.
- **`caps_visitors` has fleets**, which was to be step 9's: every third pilot a hire with a bay and its fighter in space, half of them another hire who is turned away, its wing and the wing's price.
- The replay of recorded rooms found what no scene had: an `AggressionComponent` that names a fighter of a pilot yet to come. Such a name is now the
  fighter's own number from the start (`Data::intern_minted`, 6.3).
- **What a room keeps in mind of whom it turned away** (`World::turned_away`) is no part of what `nova_sim refusals` compares: the room that was never sent
  those ships cannot have it. It holds the list itself, after every record, against what it should be, reckoned from what became of each input and from who
  is here (`turned_away::Kept`); so does `tests/broken.rs`, and `weapon_refusals.mjs` for wasm. Also compared by `tests/fleet.rs`: `a_late_joiner`
  (its state, and the digest, which includes the list; plant 284) and `a_pilot_who_was_there_after_all` (snapshot; plant 285); by `snapshot.rs` `roundtrip_exact`; and by
  every rollback run of a scene that has it, through the hash of the whole state.
- **The one refusal left in the 70 recorded rooms** is a ship with neither `ControlledBy` nor `DeathAIComponent`: 65, all from `insert` of `late_inputs_fuzz.mjs`, which
  sends a bare `makeShip` half of the time. The client sends `makeShip`'s ship only as the pilot's own, with `ControlledBy`; whatever else it sends is made by `makeNpcShip` (hires, stored
  ships, missions' ships, the old hull of a capture) or by a bay, and both set `DeathAIComponent`, which a save, a jump and a landing keep. TS takes such a ship in and flies it, but when it is
  shot down no handler of `DeathEvent` is for it: it stays where it is, without armor. Rust refuses it by name, as before group 2.
- **What `known::check` asks of a ship that a record brings** includes the components that TS sends of others: one with `PlanetData`, `{id}` on the wire, was let in and that
  component lost (`component_sweep.mjs`, the digest differs from the tick it comes). It is refused by name (`tests/refused.rs` `no_ship_is_a_stellar`, plant 286). What has no codec is left
  out on both sides, and the sweep now sends it in the record and wants TS's digest.

**As built, step 6:**

- `derive::rehull` is `rehullShip`, the derivation and the set at the ship's own id. It takes every table of a ship apart without `..`, so a new field does
  not compile until somebody says whether it stays with the pilot. What the World keeps by id and is the ship's (haggles, grudges, held ticks) goes, and its lists go
  back to the pools. The Provide systems' parts come with the next step.
- `shipChange` applies behind the oütfs of its record and ahead of the ship's name, as in TS. A shïp that is not ported drops the input, whole; one that the data do not have
  changes nothing and the rest applies; a `shipId` that is no string does not decode. `input_event_reach.mjs` sends every shïp with all oütfs by every record.
- A hull may be the first of its room to unfold, so `rehull` turns flags on. (`apply_effects` forgets the hit facts at its end. The caller of step 7 must see to that itself.)
- `turned_away::judge` goes through a record in its order, with who holds each name at that moment, so that it asks TS's `insertRefusal` of the room as it is when the
  input comes. Who falls can change whose a name is and what a `removeEntity` takes out, so it goes through again until the same fall as before. A record can be made
  that has no such answer; from the ninth time on who fell stays fallen, so it ends, and nobody comes in without one that was turned away. The room as it then is has the last word. What is written down is
  what became of each ship (`Went`). `tests/fleet.rs` `every_outcome_follows_from_the_others`: two peers, pilots who are gone and come in anew, ships of nobody, adds and removes of one name.
- `hull_changes.mjs` gives the pilots of any scene new hulls at random; `tiny.sh` plays six scenes and three made-up rooms so, with their records late as well.

**As built, step 7:**

- `own_fleet::capture_as_ship` is `tradePlacesWithCaptain`: the pilot's ship keeps its id and its place in the order and gets the prize's class by `derive::rehull`; what was the
  pilot's hull is a new ship under the PRIZE's uuid. `captureShip` needs no refusal of its own for the hull, since a prize flies here already; a ship that the record's
  set strings start may still drop the input, whole (`drop_capture_ship`).
- What the client's record leaves to the engine: the prize's position and condition, what is persistent, and who follows whom. Both holds are lost but for the
  missions' cargo. The pilot's escorts and fighters in flight stay his, for they name his uuid; the prize's wing elects a leader.
- **A pilot can be disabled at once in the new hull,** in TS as here: the armor is the prize's as it was, unless that is below the threshold, and a persistent plating or a set string that
  raises the most it could have raises the threshold too (`first_capture`).
- `honest_arrivals.mjs` has eleven cases of pilots who moved over, by the client's own `buildCaptureSetStrings`, and then left, saved or came back.
- Scenes: `derive_capture`, `derive_capture_wing`, `first_capture` (no pilot had a cloaking device, and no ship would burn), `weapons_cross_capture`, `drop_capture_ship`.
  The engine of step 6 drops the input in the first four and differs from that tick on. The soaks and `hull_changes.mjs` have pilots move over at random.

- **From the review of step 6:** `judge`'s end (above; it ended once TS's refusals no longer changed, `tests/fleet.rs` `a_record_without_an_answer`). The tests of random records have a seed for
  each room and count what they have seen over all of them (`FLEET_SEEDS=<from>..<to>` for more). Whether a ship has rounds is asked of the `ammoOutfits` that its
  WeaponsState has, as TS does, no longer of the data (`npc::has_rounds`, scene `sent_rounds`): a list may be older than the oütfs, so a record is not refused for it.

**As built, step 8:**

- **The bundle has no ship that the engine makes itself**: no `spawnTemplates`, `fighterTemplates`, `added` or `missionShips`, and no keys of them either. The plan was to keep the
  spawn keys. They would have been a second list of what the room's tables say already, made by the harness in a scratch world: a live room has no such list, and one that lacks a key would be a
  room that a peer cannot spawn in. The engine reads who can come from the tables (`spawn::parse_dude`, `parse_fleet`, the përs) and makes one template for each shïp, gövt and AI type
  at that moment, once (`spawn::template`: `makeNpcShip`, derived, and `applyStartsDisabled`). Section 5 lists the sources.
- **What the data lack is an error at load, by name**: a shïp, a gövt, an oütf that the shïp is sold with, a wëap that such an oütf mounts. For a shïp or a gövt TS fails too, as it
  stages the tables. For an oütf or a wëap it does not: `loadIfDefined` (`entity_data_loader.ts`) leaves it out with a warning, and the room runs with a ship that never gets its ShipPhysics
  or its WeaponsState (a dev build throws in the first step). That is a bug of TS and filed; the hub's ruling is not to copy it, and to refuse the room. Later both sides change
  together: an id that the data lack counts as nothing, and the ship gets all the rest it has. The refusal is in one place, `Data::named_outfit` and `named_weapon`, whoever asks: the stock
  of a shïp, what an oütf mounts, a submunition, a përs' gift, a ship of genesis, one that an input brings. They then give `None`, for which each of their callers is ready.
  (Not so a wëap in the WeaponsState of a ship that comes: it is played, `GameTables::missing_weapon`.)
- **TS's own of these ships are in a file beside the bundle** (`<bundle>.ships.json`, `scene_world.mjs` `tsShips`, `bundle_text.mjs`), which only `nova_sim derive` reads. It compares each with
  what the engine makes, and fails without that file, or if it lacks a ship that the room can make, or has one that the room cannot (but for those
  that the harness asked for beyond the room's: the list `beyond`). The ship as inserted is compared whole now, where the engine used to take TS's.
- **An old bundle is refused by name.** `split_bundle.mjs` makes the two files of one.
- `real_rooms.mjs` puts every real system into the engine and counts who is refused (local; figures stay in `rust/out`).

**As built, step 9:**

- **An AI type that TS's AI does not know** (from the review of steps 8 and 9): the engine used to refuse any but 1 to 4 where an NPC comes in, and never asked for the hull a pilot leaves
  behind, whose type it cut to 8 bits. TS flies such a ship: neither switch of `npc_decision.ts` has a `default`, so it decides nothing and goes on with what it was at, and every other
  rule asks for certain types by number. Now ours does the same, everywhere, and the type is the 16 bits of the file (scenes `ai_types`, `capture_ai_types`; every fourth seed of the soak).
- Most of it came with the steps before, as each new table and list did not compile without its place in the visit: `World::turned_away` is visited with the state
  (plant 282), `calls` and `carried` are read from records and freed with their pilots (107, 108, 283), `added` is gone, for a record owns its ships.
- `caps_visitors` had its fleets. New: every fourth visitor gets a new hull in flight (`shipChange`), and every fourth comes with a won session on a hulk, moves over into it under a new
  name and leaves as its pilot, with the hull they came in as an escort under the hulk's uuid. So the numbers and the lists of a hull that was left go round as well, against TS,
  in `nova_sim reuse`, and in `pilots.sh`, where nothing may grow.

## 12. Rulings

| # | Ruling (hub) | Section |
|---|---|---|
| 1 | `addEntity` of an escort is in scope | 2.4, step 5 |
| 2 | **Replaced:** an input that cannot be supported is dropped by itself, whole, and reported; the step runs | 6 |
| 3 | **Replaced:** no caps; lists spill past 32 oütfs, 16 wëaps, 64 kinds of cargo; soaks count crossings | 4.1, 10 |
| 4 | Tables for every shïp; report load time and memory (limits 25%, 5 MiB) | 5 |
| 5 | The load-time switches go in the snapshot as one word; everything also runs with all flags on | 5, 10 |
| 6 | The templates are dropped last, the side-file check stays | 7, step 8 |
| 7 | TS's late WeaponsComponent reset and dropped held fire are copied exactly | 2.2 |
| 8 | What can arrive without an input is settled at load; an input's hull, with its fighters, when the input is applied | 5 |
| 9 | One wëap validator, gap A's | 5 |
| 10 | The fleet rule and `turned_away` are built here, with `addEntity` of escorts | 6.2 |
| 11 | A scene in which the wëap list crosses its inline size both ways in flight, with rollback windows | 10, `weapons_cross` |
| 12 | `addEntity` is read from the record in group 2, with what CAPS 11.6 says follows | step 5 |
| 13 | CAPS 11 is split: the caps work builds mark and free for the tables of its day, group 2 extends it to its own | step 9 |
| 14 | Any ship that names a dropped escort as leader or parent falls with it, fighter or not; the pilot never does. ("And nobody else" in CAPS 5.3 is wrong and gets corrected there) | 6.2, `drop_follower` |
| 15 | Of later inputs that name a dropped ship only `addEntity` and `refundFighter` are dropped; the others do what TS does | 6.2, `drop_named` and one scene each for `autopilot`, `acceptMission`, `refuseMission` |
| 16 | The sign of a record's `-0` is kept by the caps author, now (`experiment/rust-core-lists`), with the two silent losses of 6.4 | 6.5 |
| 17 | A TS baseline of a room in play is to load, as a step of its own behind group 2 | `DESIGN_BASELINE.md` |
| 18 | The final test must show a capture, a mission refused in flight, a mission's own ship, a multi-jump, escorts in play, wasm, late records and rollback, each counted from the log; 0 fails | 10 |

The order: the lists, a refusal for each input, group 2, baselines in mid-play, item 3, then this test and the last timings.
