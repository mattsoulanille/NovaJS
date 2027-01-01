# The caps: tables that hold what the data allows

Audit and design, written on `637d10f9`. The hub chose S1 (oütfs, wëaps and cargo spill into a pool of the
`World`, 32 / 16 / 64 inline). **Built so far:** the list type and every table that spills (section 9, steps 1 to 5, but what section 8 leaves to group 2). Line
numbers are those of `637d10f9`.
Goal: no pilot, mission set or cargo that the game data allows is ever refused. TS has no
cap, so the bound is what the data makes possible, not what is common.

## 1. Summary

- **Seven tables of `limits.rs` do not cover the data:** kinds of oütf, kinds of wëap, special ships,
  rounds of a prize, dominated stellars, the hops of a route, and with them a jump's. For oütfs,
  wëaps and stellars a pilot can really get there. Four more depend on how many pilots or ships
  there are, or on how long a client leaves strings unanswered, which nothing in TS bounds.
- **Twice and four times the size do not cover oütfs, nor, with the plug-ins, wëaps.** They are worth measuring for comparison, not as a solution.
- **Proposal:** one list type, inline up to `N` entries and in a pool of the `World` above that.
  Used for every table whose bound is not small and fixed. The rest stay.
- **`admit` then has no table left to guard.** What is still refused depends on records and the
  game data, not on what others hold, so pilots do not compete for anything.
- **An input is applied whole or not at all.** A refused one is dropped alone, with what makes no sense
  without it (5.3), and the tick returns what it dropped.
- **A pilot and their escorts often come in different records** (5.3). So the room has to remember
  whose ship it refused, or the escorts that follow are orphans.
- **A bug found on the way (section 2.3):** a pilot who dominates more than 255 stellars silently
  loses most of the list. Fixed in `4d63ef01`.
- **Some tables of names only grow** while a room lives, so their limits depend on its age. Section 11: entries
  nobody refers to are used again, all of them, unseen by anything that can be observed.
- **Decided by the hub:** section 9. **The prototypes, file by file:** section 10.

## 2. The tables

### 2.1 How the bound is computed

`ts_harness/caps_survey.mjs` reads the data as TS does, with the plug-ins and with
`--no-plugins`, and computes two figures per table: what nobody can pass (*possible*), and what
some pilot can certainly have (*reached*, by buying greedily within mass, guns, turrets and what is
for sale). It prints only whether the table covers them; the figures go to the git-ignored
`rust/out/caps/`.

| Table | Holds | Size | Bound | Covered | Refused today by | Proposal |
|---|---|---|---|---|---|---|
| `MAX_OUTFITS` | kinds of oütf aboard, with count | 32 | every oütf record: a set string's `Gxxx` passes all purchase rules (`ncb/ncb.ts:552`), and a kind at count 0 keeps its Map entry | **no, and reached** | `check`, `check_records`, `admit` | **spill** |
| `MAX_WEAPONS` | kinds of wëap mounted, twice: state and local | 16 | every wëap some oütf mounts | **no, and reached** | `check` | **spill** |
| `AmmoStock` | rounds a captured ship came with | 16 | every ammunition oütf (a prize may be a hull another pilot filled) | **no**; every hull as built, yes | `check` | **spill** |
| `MAX_LIVE` | special ships a pilot's missions track | 128 | the 16 missions with the most ships | **no**; any one mission, yes | `check`, `check_records`, `admit` | **spill** |
| `Dominated` | stellars a pilot dominates | 384 (now 192 inline, 32 bits each) | every stellar that is in a system | **no, and reached** | `check`; nothing past 255 (2.3) | **spill** |
| `Route` | hops set | 64 | none: the pins may go back and forth (`spaceport/route.ts:26`), and any list is applied (`simulation_input.ts:893`) | **no** | `from_json`, with the whole log | **spill** |
| `Via` | hops of the jump under way | 64 | the multi-jump aboard and the route | by the data yes, by the route no | `check`, `check_records`, `admit` | **spill** |
| `OwedStrings` | set strings the client has yet to answer | 32 | none: a stellar can fall and be released again and again | no | `check`, `admit` | **spill** |
| `Demanders` | pilots who demand tribute of a stellar | 16 | the pilots in the room | no | `admit` | **spill** |
| `Payroll` | shïps of hired escorts | 192 | what the pilots' records bring | no | `check`, `admit` | **spill** |
| `IdKind::Other(u8)` | kinds of uuid, one `bay:` kind per pilot among them | 256 | the pilots | no | `check_numbering` | **used again**, and u32: the `Uuid` has the room (section 11) |
| `MAX_CARGO` | kinds in a hold | 64 | commodities, all jünk, 16 missions | yes | `check`, `check_records`, `admit` | **spill, for size** (2.4) |
| `Fuses` | bombs aboard | 8 | the bombs in the data | yes | `check` | keep |
| `SubCounts` | kinds in a submunition chain | 8 | the longest chain | yes | `scene::check_mounted` | keep |
| `MAX_SUPPLY` | oütfs that feed one wëap | 6 | the same, over all wëaps | yes | load | keep |
| `MAX_MIXED` | sets of oütfs that feed a wëap with one among them that a wëap makes of itself, over all wëaps | 2048 in the room | what its ships have brought so far: 2 to the number of oütfs, for each wëap fed. Full it takes 7 ms in wasm to make, and 0.1 ms each time the unused is freed | no; of one supply of the data, with two such, yes | the ship's record, or the gift's, by who finds no room: peers need not agree (NO_PANIC.md) | keep |
| `Bribes`, `StellarHaggles` | stellars of this system (they end at the jump) | 16 | the system with the most stellars | yes | `check` | keep |
| `MAX_MISSIONS` | active missions | 16 | TS's own rule (`player_state_plugin.ts:215`) | yes | TS refuses the mission itself | keep |
| `gate_arrivals` | ships staged at a gate | 8 | time: one ship in 4 s, out after 2 s | yes, whatever the data | `check` | keep |
| masks, spawn control bits | bits | 256, 64 | the highest bit the data uses | yes | load | keep |

"Keep" still means refused at load if some later data should pass it. The counts and sizes of
`NO_PANIC.md` ("Counts and sizes") are over everything the data has, by `limits_survey.mjs`, and
stay. The röids and boxes there are at once stay a void tick.

Today's refusal of oütfs is stricter than its size: it also counts every round for every wëap,
aboard or not, and everything any përs here could give (`limits.rs` `fits`, `with_rounds`).

### 2.2 Pilots per room

**Neither TS nor the server has a limit.**

- `communication/multi_room_communicator.ts:129`: whoever says it is in a room is added to it.
- `communication/rollback_relay.ts:541`: every peer that joins the room joins the relay.
- `nova_plugin/server_plugin.ts:183`: `MAX_ON_DEMAND_ROOMS` 4096 counts rooms, not pilots.
- `communication/relay_input_limits.ts:35`: a record has at most 4 MiB and 2048 inputs. Backstops.
- `nova_plugin/ship/ship_cap.ts:47`: a pilot's own ship and what its client inserts is **never
  refused**. The ship caps hold for NPCs, bay fighters and defenders only.
- `nova_plugin/escorts/escort_cap.ts:41`: 6 escorts, asked when one is hired or captured. A pilot
  file may bring more.

So neither pilots nor ships at once have a bound, and `Demanders`, `Payroll` and `IdKind` cannot be
sized for one: with `OwedStrings`, four tables that TS does not bound. They spill too, and none gets a
cap. What stops bad data is a limit on each record and at load (5.6). `Payroll` is also asked the wrong question: it lists hired escorts, but `admit`
compares it with all ships in the room.

### 2.3 The bug

`Hops<MAX>` counts in a `u8` (`systems/player/nav.rs:69`), and `Dominated` is `Hops<384>`. `of` stores
`hops.len() as u8` (`:86`): a list of 300 keeps 44, without an error. The data allows more than 255. Rust
then lacks stellars TS has, which is a desync. A `u16` is enough until the spill replaces
the type; that fix is made (`4d63ef01`, with a test and the scene `player_many_stellars`).
`MissionLog::n_live` is a `u8` too: right at 128, wrong if `MAX_LIVE` were only enlarged.

### 2.4 Cargo

64 covers the data. But a hold is 1032 of the 3224 bytes of `ShipParts`, and nearly all ships carry
few kinds. With the list type there anyway, a small inline part takes most of that off every ship and
removes a bound from `admit`.

## 3. The spill

### 3.1 Shape

```rust
struct List<T, const N: usize> { n: u32, at: Option<Slot>, inline: [T; N] }

struct Pool<T> { lists: Vec<Vec<T>>, free: Vec<Slot> }
struct Spill { counts: Pool<(u16, f64)>, weapons: Pool<WeaponSlot>, locals: Pool<WeaponLocal>,
               ids: Pool<u16>, live: Pool<Live>, .. }     // World::spill
```

- **All or nothing.** The whole list is inline, or the whole list is in the pool. Never a head here
  and a tail there: every reader gets one `&[T]` and decides once, before its loop.
- **One form per content.** In the pool exactly if `n > N`. A list that falls to `N` goes back inline
  at once. So the form never depends on history. Firing the last round does not cross: the entry
  stays, with count 0.
- `List` is 8 bytes and its inline part. With today's `N` no component grows.
- `n` is a u32, so no count of ours is left to refuse.
- Rare lists (`Dominated`, `Route`, `Via`, `OwedStrings`, `live`, `Payroll`, `Demanders`, `AmmoStock`)
  take a small `N`. That shrinks `PlayerState` (2528 bytes), `MissionState` (2584, held by mission ships
  too, which keep no log) and `FleetState` (616 per escort).

### 3.2 Copy, snapshot, restore

- **Common path: nothing is spilled, nothing is allocated.** The pool is empty Vecs.
- **Snapshot: a spilled list is written where its owner is written**, length and entries, just like an
  inline one. No handle, no free list, no section of the pool's own. (Changed from the first version of
  this document, which wrote the pool as a section: this form cannot carry a leak or an order along.)
- **Restore** first marks every list of the pool free, then takes a list for each one it reads with
  `n > N`. Inner Vecs keep their capacity, so a ring and a rollback allocate only the first time a list
  gets that long.
- So the snapshot's bytes do not depend on the pool's inner order, and after a restore nothing is left
  that nobody owns.
- **The price:** a group with a list in it can no longer be copied raw. `PlayerState`, `FleetState`,
  `MissionState` and `Demanders` write their lists one by one, as `put_parts` does already.
- **`World::clone_from`** copies the used lists under the same handles, with `copy_vec`.
- **`u8` lengths** in the codec get a longer form: 255, then a u32. `PAD`'s asserts speak of `N`; a spilled
  list asks for its own room (`Wr::more`, `Rd::more`).
- A spilled oütf list is never written as "same as the twin's": simpler, and rare.
- `verify_roundtrip` compares lists by content, not by handle.
- **Handles may differ between peers** with different pasts, as group slots do today. Nothing
  observable reads them.

### 3.3 Who owns a list: the main risk

Groups are `Copy` today, and code copies them freely: `insert_copy` (`world.rs:620`), a ship out of the
staging world (`missions/input.rs:605`), `let mut p = *w.group::<PlayerState>` (`player/hail.rs:215`),
`world_input.rs:210`, a prize's rounds (`own_fleet.rs`). A copied handle is two owners of one list: an edit of one
shows in the other, or the list is freed twice.

- **`List` is not `Copy`**, and so no group that holds one is. The compiler then names every such
  place, and each becomes a move, a borrow or `duplicate(&from_pool, &mut to_pool)`. The raw codec
  gets its own marker trait in place of `Copy`.
- **Freeing:** `World::free_group` calls a new `Group::release(&mut Spill)`. A group whose `Option<List>`
  becomes None releases it there.
- **Ships outside the room** have lists too: spawn and fighter templates, `added`, `missionShips`. The last
  two are `World`s with a pool of their own. Templates get one in `Data`, and `insert_with_parts` takes the pool
  the parts came from.
- **Check, in debug and in the soaks:** each used list of the pool has exactly one owner, and every
  handle a used list.

Making it non-`Copy` touches many lines and changes no behaviour. It is a commit of its own, before the
first list spills. The prototypes of section 6 skip it.

### 3.4 Order

TS iterates Maps in insertion order. The code already does it on slices and stays as it is:

| TS | List |
|---|---|
| `set` of a key there | in place |
| `delete` | the rest moves up one |
| `set` after a `delete` | at the end |
| a crossing, either way | the list copied whole, in order |

### 3.5 Digest and trace

Both ask `list.of(&w.spill)` and see a slice; neither can tell which form it had, and handles are never
hashed. `digest/mod.rs`'s view and `trace_fields.rs` get a reference to the pool. A digest that read only the
inline part must be caught by a test (section 7).

### 3.6 Hot loops

These run for every ship or wëap each step, and must see an inline list at no more than one branch per
ship:

- `weapons.rs:199` `weapons_system`: the scan for an exclusive wëap, the wëap loop, `has_ammo_for`,
  `consume_ammo_for`;
- `npc.rs:2032` `fire_control` and `:437` `has_rounds`;
- `ai2/decide.rs:187` `longest_reach`, `ai2/steer.rs`, `ai2/legacy.rs`, `ai2/mine.rs`, `escorts.rs`: reach and rounds;
- `snapshot.rs:499` `put_parts`, `:569` `get_parts`.

`weapons_system` takes `ship_parts` out of the `World` while it runs, and puts it back around bays and
point defense. The pools of wëaps and oütfs must go out and back with it.

Scans over all `ship_parts` for a flag (`providers.rs:75,85`, `ship.rs:703,713`) read little of each
ship but stride over its whole size. They, and the caches, are why 2x and 4x may cost something even
though snapshots hold used entries only, and why a smaller `N` may gain.

Everything else (derivations, buying, plunder, missions, hails) runs on events and may take the slower way.

### 3.7 The inline sizes

`N` for oütfs and wëaps must hold every hull as it leaves the yard, so that an NPC never spills.
Today's 32 and 16 do; so do 24 and 12. For cargo there is no such rule; 8 is a first guess, and the
prototype counts how many ships spill. Decided after the timings.

### 3.8 Rooms that live for days

| Condition | Why it holds | Test |
|---|---|---|
| **no leak** | a list is freed with its owner, or when it goes inline | the owner check after every tick of a soak in which pilots and prizes with spilled lists come, die, jump and are captured, **without any rollback**, as on the server: a restore would sweep a leak away |
| **bounded growth** | freed lists are used again, last freed first. The pool never holds more lists than were spilled at once, each as long as it ever got | `nova_sim days` plays the inputs of `caps_days` a thousand times over, and the pools' bytes at half the time and at the end are equal. A unit test makes and frees lists by the million and asserts the same |
| **a burst does not stay for good** | accepted: the pool keeps its largest size for as long as the room lives. The record limits of 5.6 bound one burst | stated, not tested |
| **equal digests whatever the inner order** | handles are not hashed and not written | two worlds with the same records; after some ticks one pool is shuffled: lists permuted, handles rewritten, dead lists put between, the free list reversed. Trace, digest **and the hash of the whole state** must stay equal to the end, crossings included. `nova_sim lists` does it for every scene. (Not the snapshot's bytes: they have padding in them) |
| the same between peers | as above | a peer that joins late from a bundle, one that rolls back all the time and one that never does |
| **snapshot cost with several ships spilled** | grows with their entries only | measured in S1 and S2, on `rdense` with 110 ships and `dense110` (6.4) |

## 4. Crossings in flight

| Up | Down |
|---|---|
| a përs' gift (inside the step) | a bomb used up: `Map.delete` |
| plundered rounds of a new kind | `outfitsDelta` to 0 |
| a docked fighter's round, if its entry was gone | jettison, cargo delivered or sold |
| `outfitsDelta`, a mission's cargo, scoops | a mission ends, a special ship dies |
| special ships as they come in, tribute won | a stellar released, a string answered |
| a cancelled jump gives its hops back | a jump takes its hops |
| a wëap mounted by any of the first four, or by a new hull (group 2) | the reverse |

- `OutfitsState` and what is derived from it cross separately: `WeaponsState` when `outfits_changed` makes it
  anew, `WeaponsLocal` where `weapons_system` follows it (`wl.n = ws.n`).
- **Rollback:** the snapshot has each list's length and entries, and these alone decide its form. So a restore
  from after a crossing to before it brings the old form back, and the replay crosses again, or does not if the
  inputs changed. Nothing about a crossing is kept outside the `World`.
- **A void tick** restores the world from before it, pool included.
- **A crossing back and forth** each tick copies at most `N` entries twice and allocates nothing.

## 5. What is left of `admit`

### 5.1 Reasons

| Today | After |
|---|---|
| every table of section 2 | gone: spilled, or covered by a check at load |
| "ships there can be at once" | gone |
| a multi-jump organizer given in flight (`check_records`) | goes with `Via`; to be confirmed when built |
| a ship with a wëap that is not ported | stays |
| a malformed input, an action that does not exist (`from_json`) | stays, per input and not per log |
| an id the game data does not have; a limit of 5.6 | stays |
| a hull that is not supported, by its record in the game data (group 2) | joined: `Data::hull_support`, scene `drop_hull` |
| **new:** what belongs to a refused input (5.3) | |

`admit` asked the bundle in two places, so rooms with equal digests could decide differently: gifts of a
përs that was in one peer's bundle and has left (`limits.rs:258`), and the röid kinds a bundle lists (`:312`).
`Limits` goes with all of `admit`, and nothing takes its place. The review's two repros stay as tests, turned
round: both rooms take the input and have equal digests after it.

The reasons that stay depend on **the record and the game data only**. The last also on earlier refusals, which
the room keeps in its state (5.3). So every peer drops the same input. No reason asks how full anything is.

**TS already works like this.** `applySimulationInputs` (`simulation_input.ts:681`) applies each input in its own
`try`, and drops the one that throws. `insertRefusal` (`:534`) drops a ship its sender may not bring in, and
`InputRefusalResource` (`:581`) tells the sender through the server.

### 5.2 The rule

1. **Is anything missing here?** Nothing of a ship is: each is read from its record, and the game data are every peer's (5.4). What the
   relay sets and this engine cannot follow is **this peer's error**, before anything is judged or applied.
2. Records are taken in TS's order: peer id, then `seq` (`:301`).
3. Each record is **judged as a whole first**: which of its inputs are refused, and which fall with them. Then the
   others are applied, in their order.
4. **An input is applied whole or not at all.** All it brings is judged before any of it is written: a
   mission's acceptance with one special ship that is not supported changes nothing.
5. The next record, of whoever, is judged after the first is applied. Later records of the same pilot are
   judged on their own, but for 5.3.
6. The step runs. A replay asks again and gets the same answer.

One room-wide limit that two pilots compete for is not left. Should one ever come back, rules 2 and 5 decide:
the first in TS's order gets the place.

### 5.3 What stands or falls together

There are 24 kinds of input (`simulation_input.ts:61`). What the client sends:

| Inputs | Sent by | Together? | Handling |
|---|---|---|---|
| `addEntity` of the pilot, of carried escorts and their fighters, hires, mission ships | an arrival or lift-off: `client/fleet_insertion.ts:380`, `:316`, `:440`, `:458`. A reconnect: `simulation_bridge_host.ts:2601` | **yes** | below |
| `refundFighter` after them | `client/fleet_ledger.ts:937` | with its carrier | refused if the carrier was refused. In TS it does nothing then, and the round is lost silently |
| whatever acts on the sender's ship, in the record that brings it: keys, route, target, turret aim | whatever the pilot did that tick; `takeTickInputs` (`tick_inputs.ts:43`) puts it all in one record | with the pilot | dropped with the pilot's ship, each reported. In a **later** record there is no ship, and TS's rule holds: nothing happens |
| `acceptMission` | `client/game_session.ts:281` | one input | the mission, its pay, cargo, oütfs, change of ship and ships stand or fall as one. TS built it so ("goes out as ONE input record", `:254`) |
| `refuseMission`, `abortMission`, `nebulaExplored` | `:293`, `:304`, `:363` | one input | the same: what a set string takes and gives is in one input (`mission_accept.ts:155`) |
| `stellarSetString`, `missionSetString` | `:331`, `:353` | one input, for a debt in the state | refused, the debt stays, and the client sends it again every 3 s (`stellar_set_string_plugin.ts:36`). The strings behind it wait. See 5.5 |
| `captureShip` | `:321` | one input | the swap and both set strings |
| `hail` | `:236` | one input | price and repair, bribe and pardon are worked out in the simulation from one input |
| `escortAction` | `:248` | no | it only queues a sale or refit. The money moves at the next lift-off: next row |
| **cost and gain apart:** a hire, a refit or a prize is paid for in the spaceport. The pilot's `addEntity` carries the lower credits, the escort's the new ship | `fleet_insertion.ts:380`, then `:316`, `:440` | the gain needs the pilot, not the other way round | an escort that is refused does not take the pilot along. It is reported, and the client puts it back on its roster, as it does with one that failed to go in (`fleet_insertion.ts:55`). It is paid for and still owned |
| **leaving one room for another:** `removeEntity` here, `addEntity` there | `client/docking.ts:304`, `:519`, `client/flying_escorts.ts:75` | yes, but across rooms | no room can take the removal back. The client holds the ship until it is told; a refusal has to put it back in its hands |
| several `removeEntity` for a wing | `flying_escorts.ts:75` | no | each stands alone. None can be refused |
| `control`, `analogControl`, `setTarget`, `setPlanetTarget`, `autopilot`, `setTurretAim`, `setJumpRoute`, `jettisonCargo` | `game_session.ts`, `control_routing.ts:153`, `frame_pump.ts:813` | no | each stands alone, so a key release survives whatever else falls |
| several `addEntity` of the debug menu | `simulation_bridge_host.ts:3175` | no | each stands alone |
| `roomSeed`, `roomRules`, `roomSpeed`, `removePeer` | the relay (`rollback_relay.ts:519`, `:560`, `:777`) | | **never dropped.** They are the room's own; one the engine cannot follow is an error of the engine, and the room stops |

**The pilot and their fleet.** The rule in one line: *a ship is refused if a ship it names as its pilot, leader,
carrier or mission's owner was refused.* It carries on down: a refused carrier takes its fighters with it, and
nobody else. **Whose leader is a refused escort falls too, fighter or not. Only the pilot never falls with an escort.**

- **In one record** this is worked out before anything is applied, whatever the order. The reconnect sends its
  fleet so: "the whole fleet lands on one tick" (`simulation_bridge_host.ts:2486`).
- **In several records** it is not enough to look at the record. On an arrival or lift-off the client waits for each `addEntity` in
  turn, and the host loads each ship's data before it schedules it (`:3083`), so ticks can pass between the
  pilot and an escort. Judging by record alone would drop the pilot and let the escorts in: orphans.
- **So the room remembers:** `World::turned_away`, rows of (peer, ship's uuid) in the order of the records. An input of
  that peer that names a ship in it is refused, and if it brings a ship, that ship joins the list. (Agreed by the hub.)
- **Only a ship that is not here is on it.** If a second copy of a ship that is in the room is refused, the first stays, and who flies behind
  it comes in, as in TS (scene `drop_over`). Each input is judged by the room as it is when that input comes: DESIGN_DERIVE.md 6.2.
- **A row has a definite end.** All rows of a peer go
  - when a ship of that pilot's is accepted (an `addEntity` with their `ControlledBy`), before the rest of its record is
    judged. So an old refusal never stands in the way of a good arrival, not even for an escort that was refused with the
    earlier ship;
  - when the peer leaves (`removePeer`).

  A row for a carrier that was refused beside a good pilot ends the same way: at that pilot's next arrival or lift-off.
- **Another peer's rows never count.** Who reconnects has a new peer id, and is judged anew even if their old
  connection's `removePeer` has not come yet.
- **So the list is at most what the pilots now in the room have had refused since their last accepted ship.** Bad data could still
  bring one bad ship after another: past 2048 rows of a peer the oldest goes. No honest client gets there: no fleet is
  near that size.
- **It is state:** in the snapshot, in what a late joiner gets, and in the digest **when it is not empty**, as strings. TS has no
  such list; an empty one adds nothing, so digests stay comparable.
- **Not** "refuse an escort whose pilot is not in the room". TS lets such an escort in, and it happens
  honestly: the pilot died or jumped a moment before.
- A reconnect whose pilot is fine and one escort is not: the pilot and the rest come in.
- A mission ship that is refused at an arrival falls alone. The mission stays; the client brings its ships
  again at the next entry (`mission_ship_plugin.ts:86`).

**Where TS itself refuses the pilot's ship,** because the uuid is held by somebody else or names another owner
(`insertRefusal`), it lets the escorts in, and Rust does as TS does: such a refusal writes no row. The group rule
covers **the engine's own refusals only**. What becomes of the escorts in TS, by `ts_harness/repro/refused_pilot_escorts.mjs`:

| The ship that holds the uuid | The escorts |
|---|---|
| stays | follow it, and are on *its* payroll. They go when their own pilot leaves |
| leaves later (`removePeer` of the old connection) | go with it, though their own pilot is still there |
| leaves between the pilot's record and the escorts' | **orphans:** no leader, on nobody's payroll, under the order "formation" without moving, until their pilot leaves or somebody shoots them |
| the same, and the pilot's ship comes in later under the same uuid | follow it again |

When Rust brings escorts, the repro becomes a scene (`ts_refusal`).

Bringing escorts by `addEntity` is group 2's; today Rust knows only pilots' ships there. The rule and its scenes
that need escorts are built with it.

### 5.4 What only this peer cannot do

A record that is fine but that *this peer* cannot follow must never become a drop: the others take it. It is an `Err` of this peer alone, with the
world unchanged; it has to join anew. It comes before all judging, for the whole tick: no group is judged, no row written into `turned_away`,
and not even the other pilots' inputs are applied.

**Missing here, or missing for everybody.** The bundle's `gameData` has every oütf, wëap, shïp and gövt of the game data, used or not
(`scene_world.mjs` `makeBundle`). So an id that is not in it is in no peer's: the input is **dropped**, by all alike. Until step 5 of group 2 a ship was looked for
in the bundle (`added`, `missionShips`), where it could be missing for one peer. Now it is read from the record, and **no input can be this peer's `Err` for a ship**. The
rules above stay for what the relay sets.

The tables a bundle numbers for itself, peers and kinds of uuid, take what comes and are neither.

### 5.5 What the caller gets

The call that applies a tick's inputs returns the list of what it dropped. That is no `Err`; the step runs.

```rust
struct Dropped { tick: u32, peer: String, seq: Option<u32>,
                 input: u16,              // its position in the record
                 kind: &'static str, uuid: Option<Uuid>,
                 because_of: Option<Uuid>, // the refused ship it belongs to
                 why: String }
```

- In wasm the same as JSON, beside the count that `apply_player_records` returns.
- **Every drop is in it**, one row per input, those that fell with another too, and those of TS's own rules
  (`insertRefusal`). What TS takes and lets do nothing, such as a target that is gone, is not a drop.
- **The way to the pilot exists:** the message `inputRefused` (`rollback_protocol.ts:2313`), sent by the server's archive, which applies
  each settled record once (`rollback_relay.ts:1240`). It has peer, tick, `seq`, uuid, kind and reason; the position is to be added. A
  peer's own list serves for showing it early; it may see a drop again after a rollback, and tells it by
  (`peer`, `seq`, position), not by tick, which the relay may change.
- **What the client must do with it:** put a refused ship back on its roster or in the pilot's file, for it has left its old room.
  For a set string: say so and stop sending it, or the debts behind it wait for ever.
- The names a refused input brought are forgotten, but for a ship in `turned_away`.

`NO_PANIC.md` "What the caller does" changes in one place: a refused input no longer costs anybody else
theirs. A void tick still costs all inputs of that tick, since it cannot name one. And a room is over only
once the state and the inputs before the void tick are confirmed; a client that predicts holds, and waits for the
rollback. A tick is judged anew each time it is played, for drops and for void alike.

### 5.6 The limits on bad data

No table has a cap, so one record or one bundle is where bad data is stopped. Over a limit **the input** is refused,
or the load. (`intake.rs`)

| Limit | Holds for | Why nothing honest reaches it |
|---|---|---|
| 65 535 entries in any list or record (`intake::MAX_LIST`, exists) | every list of an input, or of one entity in a bundle: oütfs, cargo, bits, a route, stellars dominated, strings owed, demanders, payroll. Not the lists of the room itself (its entities, their order, entrants, missions' ships) | lists of ids name different records, and the engine numbers no more than that of any kind of the game data. A route is clicked together on the map, pin by pin |
| 2048 inputs in a record (TS's `RELAY_INPUTS_MAX_INPUTS`) | what one record can add to the four tables: strings owed, demands, escorts on the payroll, kinds of uuid | the relay drops a longer one before anybody sees it. It was set far above the largest reconnect (`relay_input_limits.ts:16`) |
| 4 MiB for a record (the relay's) | the memory behind all of these | the same |
| 1024 special ships in one input | `live` | above all ships of the sixteen missions with the most (`caps_survey.mjs` checks it) |
| 100 000 of a kind (`MAX_OWNED`, exists) | what one input gives; counts aboard a ship that comes in. Not aboard a ship of the room's own bundle: several inputs add up, and a late joiner must be let in | as before |

The four tables themselves:

| Table | Grows by | So |
|---|---|---|
| `OwedStrings` | one `hail` each | at most 2048 a record. Without limit over time only if a client hails on and never answers; each costs it an input and the room a few bytes |
| `Demanders` | a pilot in the room, once | never more than there are pilots |
| `Payroll` | one `addEntity` each | never more than there are escorts in the room |
| `IdKind` | a pilot with a bay, once | used again, so never more than there are such pilots and shots of theirs |

A route counts once more for each snapshot that holds it: 65 535 hops take 128 KiB, so 45 MiB over a ring of 360, and
`dominated` as many. So both have a limit of their own, 4096 (`intake::MAX_STOPS`), far above what the map and the data allow.

A pilot who sends good records without end can fill memory in TS too. The relay's rate limit is the guard there,
and stays the only one.

## 6. The measurement

### 6.1 Builds

All from this branch with `experiment/rust-core-gaps` merged in (the `u8` fix, the void-tick rule), so that they share one base; each on a
throw-away branch, none to be merged.

| Build | What | `ShipParts` | `MissionState` | Covers the data |
|---|---|---|---|---|
| base | as it is | 3224 | 2584 | no |
| P2 | oütfs, wëaps, live ships ×2 | 5016 | 4632 | no |
| P4 | the same ×4 | 8600 | 8728 | no |
| S1 | spill of oütfs, wëaps, cargo; `N` 32, 16, 64 | 3224 | 2584 | yes |
| S2 | the same; `N` 24, 12, 8 | 1880 | 2584 | yes |
| S3 | S2 and the lists of player, mission and fleet | 1880 | about 550 | yes |

Bytes by `size_of`, base measured, the others computed; each build prints its own. S1 against base is the
price of the mechanism alone, S2 against S1 the gain of smaller ships, S3 against S2 the gain with missions and
wings.

### 6.2 What each leaves out

- **P2, P4:** only constants, a larger `PAD` and a `u16` for `n_live`. Cargo stays, being covered. They
  do not cover the data, so they are a lower bound of what an array that does would cost.
- **S1, S2:** the pool, its place in the snapshot, the lists of `ShipParts` and the loops of 3.6. `List` stays
  `Copy`, `admit` stays, and the player's other tables stay. This is honest for step, snapshot and
  rollback as long as nothing leaks: the owner check of 3.3 runs once over each fight, untimed.
- **S3:** the other lists. Only if S2 is chosen or close.

### 6.3 The table

One row per build and fight; each figure with its change against base, **above 3% flagged** either way
unless the spread is larger.

| Figure | From |
|---|---|
| bytes per ship | `size_of`, printed by the build |
| bytes per snapshot, ring | `nova_sim memprobe` |
| snapshot, restore | `nova_sim snapbench` |
| K=60 rollback, resim, step | the four real fights: `rdense` and `rwings`, 50 and 110 ships, native and wasm |
| the same, synthetic | `quick_native.sh`, with `wings110` for missions |

Commands for the hub (I time nothing), with each build's `bench_native` and `nova_sim` in a directory of its own:

```
QUICK_BINS="base=<dir> p2=<dir> p4=<dir> s1=<dir> s2=<dir>" bench/quick_native.sh
REAL_FIGHTS="rdense rwings" REAL_SHIPS="50 110" REAL_KS=60 bench/real_bench.sh
```

The first interleaves the builds, so it is the one to trust for small differences. The second takes one
build at a time and measures wasm; it has to run in turns, base first and last. Figures of the real
fights go to `rust/out/` only.

### 6.4 With ships spilled

In no real fight does anybody spill, so that has to be made. A small script (`bench/spill_bundle.mjs`, to write) takes a
fight's bundle and adds oütf kinds **with count 0** to its first `k` ships, until each is over `N`. Such an entry is
legal, TS keeps them for spent rounds, and it changes nothing in the fight. The ticks are the same, only the lists
are longer.

- **Fights:** `rdense` with 110 ships (figures local) and `dense110` (synthetic, may be written down).
- **k:** none, 8, and every ship.
- **Builds:** S1 and S2 against themselves with none; P4 with the same bundles, as long as they fit it.
- **Figures:** snapshot, restore, bytes per snapshot, K=60 rollback; and the pool's size at the end.
- **Left out:** spilled wëaps and locals, unless a wëap with count 0 turns out to load. The entries are larger
  than oütfs', so then a second fight in which pilots really have that many.

No figure of these is held against the 3%: few rooms ever pay it. They are to show that it grows with the entries
and not with the ships.

**Before any timing** each build passes the parity scenes with rollback, and the spill builds a scene
that crosses. A build with wrong results has no figures.

## 7. Scenes and tests

The `caps_` scenes that exist, each of which the build before the lists refuses. `nova_sim lists` says of each how often every list crossed.

| Scene | Shows |
|---|---|
| `caps_cross` | a pilot over `N` and back for oütfs and cargo, and over `N` for wëaps; a fighter's template, an entrant and a mission ship with long lists |
| `caps_live` | special ships over `N` and back, by a mission accepted, its ships lost and the mission given up |
| `caps_player` | stellars, a route, a jump's hops, strings unanswered, pilots after one stellar: each over `N` |
| `caps_payroll` | more escorts on a payroll than fit, and then not |
| `caps_rejoin` | a pilot comes back to 193 escorts with a stale payroll of the same length |
| `caps_prize` | a hull over `N` captured, with its rounds (`AmmoStock` over `N`), which were not in order |
| `caps_magazine` | what a prize remembers of its rounds, over `N` and back: TS writes `ammoStock` anew whenever a ship is captured (`boarding_plugin.ts:1442`), so another pilot's escort that has fired most kinds gets a shorter one |
| `caps_leave` | 17 pilots who demanded tribute of one stellar all leave in one tick: its fleet stands down, their list is freed |
| `caps_odd` | a stellar twice on the list, released and dominated again; a spilled route whose first hops cannot be flown; a gift of a gun he has; an arriving ship of a multi-jump disabled |
| `caps_full` | a pilot with every oütf of the data, flying, fighting, landing fighters |
| `caps_days` | pilots with everything spilled come, cross, fight, die, leave; the room is played for days (3.8) |

**Group 2's:** the scene that brings a *wëap* list back inline (a list of wëaps shrinks only with a new hull; until then only the
tiny build has it cross back), and a pilot who moves over into a prize with lists over `N`. Both are there: `weapons_cross_hull` and
`weapons_cross_capture`.

**The tiny build** (`rust/tiny.sh`): every inline size is 2, so ordinary scenes live in the pools. Every scene, the soaks and all rollback
checks run with it, against TS and against the normal build, whole states included.

**Of the refusals (section 5) there are:** the scenes `drop_release`, `drop_pilot` (one record), `drop_two`, `drop_mission`,
`drop_capture`, `arrive_bomb` and `ts_refusal` (what does not need an escort); in the tests `void_rollback`, with a drop in
the same window (`rooms.rs`), `drop_missing` and the reviews' two repros turned round (`refused.rs`). `drop_rollback` is every rollback check of a `drop_` scene.
Group 2's, for they need an escort by `addEntity` or `turned_away`: `drop_escort`, `drop_again`, `drop_rejoin`, `drop_late`, and the
rest of `drop_pilot` and `ts_refusal`.

As designed:

| Scene (synthetic data) | Shows |
|---|---|
| `caps_cross` | a pilot goes over `N` and back, for oütfs, wëaps, cargo and special ships; one kind removed and added again while spilled, and once more right after coming back |
| `caps_cross`, rollback | windows that begin before and end after each crossing, both ways; also with the input that crossed taken away |
| `caps_cross`, holds | what today's check misses: a fighter's template with a hold over `N`, launched and docked; an entrant whose first step (`provided`) brings one; a mission ship with one; a ship that comes for a pilot who sent nothing and takes their `live` over `N` |
| `caps_full` | a pilot with every oütf of the data and all their wëaps, fighting, landing fighters, jumping |
| `caps_prize` | a hull over `N` captured, with its rounds; a ship with a spilled list dies |
| `caps_player` | more than 255 stellars dominated, a route over 64 hops, 33 strings unanswered, 17 pilots after one stellar |
| `caps_names` | the tables of section 11: pilots, missions and named ships come and go; a second peer numbers everything differently |
| `caps_visitors` | **hundreds of different pilots pass through one room**, about ten at once; `pilots.sh`: thousands (11.5) |
| `caps_days` | the soak and the shuffled pool of 3.8 |
| `drop_release` | **a key release in the same record as a refused input**, before it and after it: the key is up, the input is reported |
| `drop_escort` | **a rejoin with one unsupported escort**: pilot, other escorts and their fighters come in; the one is reported. Again with a carrier, whose fighters fall with it, and a refund for its bay |
| `drop_pilot` | **a refused pilot with good escorts**, in one record: nobody comes in, each is reported with the pilot named. The same with escorts and a mission ship in later records, ticks apart; and a refused carrier beside a good pilot |
| `drop_again` | **refused, then a good ship with the same escorts:** all come in, those refused before too. Also with an escort's record of the first try landing after the good ship |
| `drop_rejoin` | **refused, then the pilot leaves and rejoins** under a new peer id with the same uuids: judged anew, whether `removePeer` of the old id comes before or after. The list is empty at the end |
| `drop_late` | **a late joiner between the refusal and the escorts:** drops them as the others do, with the same rows and digest |
| `ts_refusal` | TS refuses the pilot's ship and takes the escorts: the four cases of 5.3, against TS |
| `drop_two` | **two pilots in one tick**, one refused, whichever id is first: the other's applies, the refused one's next record of the tick is judged on its own |
| `drop_rollback` | **a rollback across a refusal**: the same input is dropped again, with the same row; also when the window begins between the refused pilot and their escorts, and when a late record brings the pilot in before |
| `drop_mission` | an accepted mission with one unsupported ship: no mission, no pay, no cargo, no ship; the offer still stands |
| `drop_capture` | a `captureShip` whose set string brings a ship with a wëap that is not ported (`player/input.rs:245`): dropped, the prize stays where it is; `drop_capture_ship` is the same for a pilot who moves over |
| `void_rollback` | **a void tick on a timeline that is then rolled back**: void with one set of inputs, then other inputs come in for an earlier tick, and every tick runs. The caller holds and does not end the room. Together with `drop_rollback`: a drop and a void tick in one window, either first |
| `arrive_bomb` | an entrant with a bomb aboard: its fuse is drawn in the room, not taken from the bundle (`player/world_input.rs:212`) |
| `drop_missing` | a ship that only this peer's bundle lacks, among good inputs of others, and together with a refused pilot: an `Err`, nothing applied, no row in `turned_away`; the other peers go on |

- Trace, digest and rollback against TS, native and wasm, through `parity.sh`, as every scene. TS refuses none of this, so
  a `drop_` scene is compared with a TS run without the dropped inputs. While `turned_away` holds something, by trace only.
- Every `drop_` scene is run by two peers, one of them joined late, between the refusal and what follows from it.
- The soaks get an option that starts pilots a few kinds under `N`, so that they cross by chance, and count the
  crossings each way and those inside a rollback window. Another mixes refused inputs in. No such count may be 0.
- Unit tests: `List` against a plain Vec under random edits; spilled lists written, read, and read into
  a used `World`; a pass with nothing spilled allocates nothing; each limit of 5.6 met and passed by one.
- Real data, local: a pilot with every oütf there is, in the rooms `limits_survey.mjs --rooms` builds, must load,
  run and roll back.

Planted faults, each of which must be caught by the scene or test named:

| Fault | By |
|---|---|
| the crossing down not done | unit |
| a list not freed with its ship | owner check, `caps_days` |
| a handle copied, not the list | owner check, `caps_prize` |
| the re-added kind put in its old place | `caps_cross` |
| a spilled list written short, or not read | rollback of `caps_cross` |
| `restore` leaves an old, longer list, or does not free the pool first | unit, rollback |
| the digest reads only the inline part | `caps_cross` against TS |
| a handle in the digest or the snapshot | the shuffled pool |
| `WeaponsLocal` does not follow across | `caps_cross` |
| a length in a `u8` | `caps_player` |
| the whole record, or the tick, dropped for one input | `drop_release`, `drop_two` |
| part of a refused input applied | `drop_mission` |
| escorts of a refused pilot let in, same record | `drop_pilot` |
| the same, later record | `drop_pilot` |
| `turned_away` not in the snapshot | `drop_rollback` |
| ... not in what a late joiner gets, or not in the digest | `drop_late` |
| ... not cleared when a ship is accepted | `drop_again` |
| ... not cleared when the peer leaves, or looked up without the peer | `drop_rejoin` |
| TS's own refusal writes a row | `ts_refusal` |
| one refused escort takes the pilot along | `drop_escort` |
| a ship missing in this bundle taken for a refusal | `drop_missing` |
| a drop that is not reported | every `drop_` scene compares the list |
| the ship `captureShip` brings is not looked at | `drop_capture` |
| an entrant's fuses taken from the bundle | `arrive_bomb` |
| a void tick ends the room before its past is confirmed | `void_rollback` |
| a list of a template shared, not copied | `caps_cross`, holds; owner check |
| a number used again while somebody refers to it: one field left out of the visit, a record not visited, freed one mark too early | `caps_names`, `caps_visitors` |

Six faults the last review planted were caught by no test:

| Fault | What becomes of it |
|---|---|
| no limit on special ships for an owner who sent nothing (`limits.rs:540`) | gone with the limit. Its case crosses `N` in `caps_cross`, holds |
| no ship cap for entrants (`:504`) | gone with the limit. `caps_player` has a payroll over `N` |
| an entrant's cargo not counted (`:523`) | gone with the limit; crosses in `caps_cross`, holds |
| a mission ship's cargo not counted (`:525`) | the same |
| an unported wëap on a ship `captureShip` brings | stays: `drop_capture` and its plant |
| fuses from the bundle | stays: `arrive_bomb` and its plant |

## 8. Group 2

What `DESIGN_DERIVE.md` (`a57a797b`) says of these tables, and what changes:

| There | Here |
|---|---|
| section 6: `MAX_OUTFITS` 32, `MAX_WEAPONS` 16, `AmmoStock` 16 and the multi-jump's 64 hops refuse a new hull | none of them does. The table goes |
| section 6, ruling 3: `MAX_OUTFITS` stays, the soaks count refusals per cap | they count crossings |
| section 6, ruling 2: a refusal is an error, earlier inputs of the tick are applied, the caller restores or stops and must not `step` | the input is dropped, with what belongs to it, and the step runs (5.2). Check first, then write: unchanged |
| section 4: `admit(ship, data)` asks caps and what is ported | only what is ported: `hull_support`, `outfit_support` |
| section 5: `admit` counts what can still be granted or refunded to the new ship | not needed. That a përs' gift is supported stays settled at load |
| section 4: `derive(hull, &Outfits)`, `Derived`, `rehull(.., Outfits)` hold lists by value | `derive` takes a slice; the lists it makes are written with the pool at hand; `NewShip` owns its lists until written |
| section 4: groups destructured without `..`, written with `World::insert` | the same, but putting an entity in the place of another drops all the old one had: its groups with their lists (oütfs, wëaps, cargo, route, jump, strings owed, payroll, the missions' lists) and the pilot's row in `World::pilots`. What is kept has to be moved out first, or duplicated. So that nobody loses one by accident, `World::insert` takes a new uuid only, and whoever means to replace says `insert_or_replace` |
| the old hull that becomes an escort keeps its oütfs | what it keeps is moved to it, and its `AmmoStock` may spill. Not all: persistent oütfs and kinds at count 0 leave the list. At the cap on escorts there is no escort, and the list has to be released |
| section 8: the snapshot gets a word of flags | and `turned_away`; spilled lists go with their owner |
| section 1: Rust refuses `addEntity` of an escort; group 2 brings it | it is what 5.3 is about: the pilot-and-fleet rule and `turned_away` come with it |
| section 5: `admit` turns load-time flags on | only for an input that is applied, not for one that is dropped |
| section 10: a unit test per cap, a mutant for `admit` after the first write | crossing by swap, both ways; the mutant stays |

**Order of work:** the pool before group 2's `rehull`, if it can be chosen. Otherwise `rehull` is written
against `Copy` lists and gone through again. The refusal rule should be settled first in either case, since
both write `apply_records`.

## 9. Order of work, and what is settled

1. The `u8` of `Dominated` (2.3): done, `4d63ef01`.
2. P2, P4, S1, S2, when the hub says so, on one base: this branch with the tip of `experiment/rust-core-gaps` merged in; it times them and chooses. S3 waits for S2's figures.
   **Done: S1 was chosen.** The prototype branches are not merged.
3. Groups that hold a list lose `Copy`. No behaviour changes. **Done.**
4. `List` and pool: oütfs, wëaps, cargo. Then player, mission and fleet. Scenes with each. **Done.**
5. `admit` out, refusal per input in, the limits of 5.6, `IdKind`, the mark-and-free machinery of section 11 for every table that
   exists today, `NO_PANIC.md` and `limits.rs`'s table rewritten. **Done**, `added`, `calls` and `carried` freed with it.
6. With group 2: the fleet rule, `turned_away`; `addEntity` read from the record, so that a log can go on for ever (11.6), and escorts in
   `caps_visitors`.
   Its checks call `World::check_lists` after every input, not only every tick.

Settled by the hub: the single input is dropped, not the record; the four tables spill; S3 waits.

Also settled: `turned_away`, with the end of a row as in 5.3; where TS refuses the pilot's ship, Rust does as TS does, and TS's
escorts are reported (`PROGRESS.md`, "TS bugs found"); the client's part is listed in `PROGRESS.md`, "Switch-over work in
`packages/`"; the tables of section 11 are used again, not only widened.

## 10. The prototypes, file by file

History: what was planned for the four builds that were timed.

Lines are of `637d10f9` (before the merge of 6.1), in `rust/crates/sim/src` unless said otherwise. Nothing is built yet.

### 10.1 P2 and P4

| File | Lines | Change |
|---|---|---|
| `components.rs` | 347, 348 | `MAX_WEAPONS` 32 or 64, `MAX_OUTFITS` 64 or 128. `MAX_CARGO` (567) stays |
| `systems/missions/state.rs` | 22 | `MAX_LIVE` 256 or 512 |
| | 113, 127, 164 | `n_live`: u8 to u16. The codec at 485, 511 follows by itself |
| `snapshot.rs` | 78 | `PAD`: P2 1408, P4 2688. The asserts at 81 to 85 say if it is too small |

Both differ in those numbers only. The `u8` lengths of `put_parts` hold up to 255, so they stay. `missions/input.rs:524`, a
debug assert that a list has one of two lengths, stays true. Tests that fill a table to its old size fail and are left:
`tests/refused.rs`, the caps in `limits.rs`.

### 10.2 S1

New file `spill.rs`: `List`, `Pool`, `Spill` with `counts`, `weapons`, `locals`; the owner check. About 150 lines.

| File | Lines | Change |
|---|---|---|
| `components.rs` | 388 to 428, 573 to 580, 640 to 650 | the four types get `at: Option<Slot>`; `slots[..n]` becomes `of(&pool)`, `edit(&mut pool)`; add and remove go through them. `Copy` stays |
| `world.rs` | struct, 577, 609, 620, 675, 822, 851 | `spill`; freed in `free_group`, copied by content in `insert_copy`; `clone`, `clone_from` |
| `groups.rs` | 97 to 127, 210 to 233 | `Group::release`; `put` and `get` of `ShipParts` get the pool |
| `snapshot.rs` | 499 to 645, 1184, 1236, 1300 | a spilled list written after its length, 255 as the mark; the pool freed as `decode` begins; `verify_roundtrip` by content |
| `digest/mod.rs`, `digest/components.rs` | the `View`; 312, 728, 859, 1598, 1792, 1859 | the pool in the view |
| `trace_fields.rs`, `cli/src/main.rs`, `bridge/src/lib.rs` | 52 to 88; 431; 500 to 520 | the pool |
| `scene.rs` | 677 to 686, 742 to 800, 888, 903 | a long list is loaded into the pool, not refused |
| `limits.rs` | 87 to 104, 263, 396 to 470, 600 to 640 | the checks for oütfs, wëaps and cargo left out |
| **hot:** `systems/weapons.rs` | 62 to 170 | `count_ammo`, `has_ammo_for`, `consume_ammo_for` and the two like them take a slice |
| | 208, 318, 323, 402 | `spill` goes out and back with `ship_parts` |
| | 219 to 397 | the lists taken as slices once per ship; `wl.n = ws.n` (234) may cross |
| **hot:** `systems/npc.rs` | 437 to 451, 2046 | slices |
| **hot:** `systems/ai2/` `decide.rs`, `steer.rs`, `legacy.rs`, `mine.rs`, `cloak.rs`, `stellar.rs` | 46 to 61, 187, 211; 281; 58; 20, 41 to 45, 84; 233; 76, 155 to 180 | slices |
| `systems/escorts.rs`, `cloak.rs`, `contraband.rs`, `reputation.rs`, `point_defense.rs` | 599; the oütf loops; 40, 46; 620, 646; the one use | slices |
| `systems/ship.rs` | 266 to 275, 373, 424, 850, 863 | derivations take a slice |
| `systems/bays.rs` | 114, 326, 363 to 376, 532 to 584 | a docked fighter's round may cross |
| `systems/spawn.rs`, `bays.rs` | 617, 702 to 711, 857; 326 | templates get a pool in `Data`; `insert_with_parts` copies from it. (With `N` 8 for cargo, a template may well be over) |
| `systems/player/outfits.rs` | 174 to 320 | add, remove, `derive_weapons_state`; the array of 236 becomes a Vec |
| `systems/player/cargo.rs`, `player_escorts/pool.rs`, `asteroids.rs`, `missions/mod.rs` | 16 to 71, 126, 158; 27 to 104, 283; 414 to 423; 405 to 419 | the four ways into a hold |
| `systems/player/board.rs`, `plunder.rs` | 221 to 257, 331, 523, 548; 90 to 111 | whole lists copied out and back: here a handle could get two owners |
| `systems/player/mod.rs`, `control.rs`, `own_fleet.rs`, `world_input.rs` | 478, 603 to 640; 43; 73 to 80, 210; 200 to 210 | slices; `insert_copy`'s caller |
| `systems/missions/input.rs`, `boarding.rs` | 489 to 534, 605, 659; 172 | `add_to` on a list; mission ships from the staging world |

About 35 files, most by a line or two. The order: types and `spill.rs`; then what the compiler shows; then `weapons_system`; the codec
last. After each step the parity scenes.

`Copy` stays for speed of building, so the owner check is what finds a handle with two owners. It runs once over each fight
and over `caps_cross` before S1 is handed over.

### 10.3 S2

S1, and `components.rs` 347, 348, 567: `N` 24, 12 and 8. Nothing else: if S1 needs a line that knows
a size, that is a mistake in S1. `PAD` stays, so the two differ in the layout alone.

### 10.4 For all

- `bench/spill_bundle.mjs` (6.4), and a line in `memprobe` for the pool's size and the ships that spilled.
- Each build is handed over as a directory with `bench_native`, `nova_sim` and the wasm file, with its sizes, and its
  results of the parity scenes, trace, digest and rollback.

## 11. Tables of names that only grow

A bundle and the records bring names, which `Data` numbers: `World` holds the number. Nothing takes a number
back, so `check_numbering` (`limits.rs:111`) refused once so many had *ever* come, however few were there. That made a limit
depend on the room's age. **Built:** `reused.rs` (the tables) and `unused.rs` (who is in use, and `free`).

### 11.1 What grows

| Table | Number | Grows with | Proposal |
|---|---|---|---|
| `id_kinds` | u8 | each peer that ever came, if there is a bay: `bay:<peer>` (`bays.rs:265`) | **used again**; u32, as the `Uuid` has 30 bits for it |
| `player.peers` | u16 | each peer that ever came | **used again**; u32, or the number of pilots would be a limit of the room |
| `player.added` | u16 | **each `addEntity`**: every take-off and arrival. Each entry is two `World`s of one ship | gone: the input owns its ship (`player::arrival`), and it goes with the record |
| `player.calls` | u32 since `4d63ef01` | each pilot brought, twice (`derived` and `provided`) | **used again**, equal ones shared |
| `law.carried` | u16, else "too many pilots" | the same, up to four JSON values each time (`reputation.rs:361`) | **used again**, equal ones shared; u32 |
| `missions.strings` | u16 | mission ids; names and subtitles of mission ships | u32, **used again** |
| `missions.defs`, `law.notices`, `law.strings` | u32 | missions accepted, notices, pilots' and ships' names | **used again** |
| `missions.ships`, `staging`, `refused` | | ships of missions that records bring | gone, as `added` |
| `names` | u32 | each ship brought, by its uuid | **used again** |
| `player.spobs` | u16 | ids in records | u32. An id that one input is about is looked up, never added: an unknown stellar matches no debt, as in TS. The lists an entrant brings do add theirs, up to 4096 each |
| `cargo_keys` | u16 | ids in records | **used again**; u32. The data does not bound them: TS lets a hold have any key, and it shows in the digest. Those there when the bundle is loaded stay |

`added` and `carried` are the ones the question did not name, and `added` is the first to matter: its number is
full after 65 535 take-offs, and its entries are by far the largest.

### 11.2 What it costs to widen only

Example: 10 pilots, each taking off every 5 minutes with 6 escorts. That is 2880 take-offs and about 20 000 ships a
day. By the sizes of the types, not measured:

| Table | Per entry | A day |
|---|---|---|
| `added` | about 20 kB (two worlds of one ship) | 60 MB for the pilots, 400 MB with escorts (group 2) |
| `carried`, `calls` | 1 to 10 kB of JSON, twice | 6 to 60 MB |
| `names` | about 100 bytes, its rank included | 2 MB |
| `missions.defs` and `strings` | about 500 bytes a mission | 1 MB or less |
| `peers`, `id_kinds` | about 100 bytes each | far under 1 MB |

A wasm memory never shrinks, and ends at 4 GB. Time grows too: every table is searched from its start for each name, and one new
uuid ranks all of them again (`index_uuid_order`). For `peers` and `id_kinds` that is little, but a limit
that depends on how many ever came is wrong however far away it is. So **every table here is used again**; the wider numbers
are only for how many are in use at once.

### 11.3 When the last reference is gone

Not by counting references. The groups are copied freely, and a restore brings references back that were counted
as gone; a count would have to be in every snapshot. Instead the engine looks, when the caller says so (`unused::free`).

A number can be named by: the `World`; a snapshot that can still be restored; a record that is read and can still be applied, or
applied again; what a display has been sent; another entry of `Data` (a mission names its strings, a peer its `bay:` kind).

The caller names the oldest snapshot it may still restore, taken before the inputs of tick `T`. No record for an
earlier tick can come any more. **One step, not the two that were first planned:**

1. The records before `T` are dropped, and with them the entrants and the missions' ships that they brought.
2. **Mark:** the state in that snapshot, the present one, the records left, what a display has, the entrants and missions' ships
   left, and what `Data` holds for good, which is noted once at the end of the load. Then the entries found are followed
   to those they name.
3. **Keep** those in each table, free the rest.

**Why that is enough.** Every state from `T` on comes from the `World` at `T`, the records from `T` on and `Data`. The step
copies numbers and makes none up. So what is freed is in no state from `T` on, however often the room rolls back within that
range. The snapshots from before `T` may still name it, and `forget_unused` empties them, so nobody has to wait for them to age. The
present state is marked too, for it may have been made from inputs since read again: from there the room goes back, or on, and a digest may be
asked for first. A snapshot that was left aside by a restore to an earlier state may be of that kind too, so it is emptied as well, and cannot
be named as the oldest.

- **The caller's part.** One call, `forget_unused(slot)`, whenever it likes. The engine keeps the records itself and knows the tick of
  the snapshot. Until it is called nothing is freed; forgetting it costs memory and never a wrong result.
- **What the caller must know: the relay is done with every tick before that snapshot's.** No record may still come, or be put on another tick,
  before it. The engine cannot tell: a later log is accepted with whatever it says of those ticks, for it may well have the records that were
  played, and a new one among them is applied by the others and not here. Nothing is said, and the room is another from then on.
  TS's relay says when it is done: `settledTick` (`rollback_relay.ts:63`).
- **References end by themselves.** Nothing in a room lists its past visitors: a stellar drops demanders who are gone
  (`defense_fleet_system.ts:252`), and what a ship or a stellar remembers of others (aggressor, last shot, target) is a fixed number of
  fields. A pilot who shot at a stellar years ago may stay named there; that is one entry a field, not one a visitor.
- **Missions' ships of a pilot who left** stay in the room and name them (`ownerDisconnected`). So that number stays in use, rightly:
  the pilot can come back under the same uuid.

### 11.4 What a number used again does

**Nothing that can be observed, and each peer does it when it likes.** It is not part of the room's agreement: no record, nothing
in the digest, nothing sent.

| Where it could show | Why it does not |
|---|---|
| digest, trace, what a late joiner gets | hold the strings, never the numbers |
| order of uuids | `uuid_cmp` goes by the strings. Its ranks are made anew when a name comes, also one that gets a number used before |
| order of records | by the peer's string (`player/input.rs`, UTF-16 as TS) |
| order of lists | by insertion, or by string. None may go by number; peers with different bundles number differently today, so this holds already, and gets a test of its own |
| new uuids | `mint` counts up over all kinds (`world.rs:792`), as TS's `IdFactory`, and that count is never set back. A kind used again gives `bay:<new peer>:<n>` with an `n` nobody had |
| snapshot bytes | differ between peers, as today; they never leave the process. (Unlike the pool of 3.8, whose order shows in no bytes at all) |

- **One string must have one number.** Records can name `bay:x:7` before `x` has a bay, or after `x`'s kind was freed. Today such a string
  becomes a plain name, and if `x` then gets a kind, the same string has two forms that do not compare equal; TS sees one. So
  a string of the form `bay:<peer>:<n>` is always read as a minted uuid and gives its kind a number, which is freed as any other. (Today
  the bundle brings all kinds before any record is read. With `addEntity` read from the record this starts to matter.)
- **A mint needs a kind's number at hand:** a peer in use keeps its `bay:` kind in use.
- **The risk is a reference the visit misses.** So each table gets a type of its own for its numbers, and one function visits them
  all, with every group and every input destructured without `..`: a new field does not compile until it is dealt with.
  A freed row is empty until it is used again, so a number still in use shows in the digest at once.
- **Only equal rows are one**, and equal is what prints alike: -0 and 0 are two.
- **What the display is sent stays readable** until the next `bridge_encode`: the strings are copied for it, so `forget_unused` may come between
  that call and the reader.
- **A new log is not a new room.** `load_inputs` keeps the tick that is confirmed: nothing before it is applied again, whichever log says so.
- **A state made by inputs that a new log no longer has** is none of the room. `load_inputs` finds the first tick whose records differ, and marks the
  snapshots from after it, and the present state if it is one. `restore` and `forget_unused` refuse them, whichever is called first, and the
  latter empties them, for nothing keeps what they name. The mark stays: a third log may be like the first, but it was read anew. The snapshot
  at that tick's own frame is from before its inputs and stays good, as a late record needs. What is taken of a marked room is marked, until it
  goes back to a good snapshot.
- **What is outside and goes by numbers** has to be told: the bridge to the display sends each string once, with its number. When
  a number was freed it sends all strings anew, under numbers of its own that it never used.
- **Memory** is that of who is there, plus what came since the last call.
- **Not chosen:** building `Data` anew from the room's own state, as a late joiner does. It is the simplest code, but the room
  stands still for a load.

### 11.5 Tests

- **`caps_visitors`: hundreds of different pilots through one room**, at most ten at once, each with their own peer id, uuids and names
  (`scene.visitors`, `ts_harness/visitors.mjs`: `count` says how many). They launch a fighter, demand tribute, accept a mission with a named
  ship, and leave; some by `removePeer` in the middle of a fight, with their shots still in flight; some come back. Against TS, as any scene.
  Some get a new hull in flight, some move over into a prize (DESIGN_DERIVE.md, step 9). It passes 256, the old limit for kinds. That there can be more than 65 535 `peers` too is a unit test of the tables alone,
  with a million peers and no world.
- **5000 different pilots through that room** (`rust/pilots.sh`; by hand, not in every round):
  - **Against TS** by the digest every 60 ticks and at the end, and by the dropped inputs. No trace: one of a run this long would be many
    gigabytes, and the 300 pilots of `caps_visitors` have it at every tick. (At first TS seemed too slow for so many. It was the harness: `addedBundle`
    staged the records of all pilots for each of them, which is the square of their number.)
  - **The engine against itself** (`crates/cli/src/pilots.rs`), in trace, digest, dropped inputs and the whole state after every tick, those
    played again too. The state is compared by name (`state::ByName`), as numbers differ. One engine reads the log at once. The others
    get it in pieces, as a room does (`InputLog::read_on`): one never
    frees; one frees after every tick; one gives numbers in another order, and every sixth tick runs ahead without the inputs to come,
    frees there, and goes back to before that.
  - **Nothing grows:** no table, nor the bytes held, is longer in any later piece than in the second and third, but for a twentieth
    (no two pieces have quite the same pilots at once), and for a table, where numbers are given in another order, but for one of the
    blocks they are given in. In the engine that never frees, all are. The cache of posed hulls is not counted among the bytes: it fills
    up to a limit of its own, however few the pilots are.
- **`nova_sim reuse`, on every scene.** Three runs must equal the straight one in trace, digest and dropped inputs, and end with
  the same tables in use: one that frees every tick, twenty behind, and goes back to there every fifty; one
  whose inputs are read again meanwhile, as in 11.6; and one that gives numbers in another order. The log read again must add nothing. In the end
  no row of any table may be left that neither the room, the records to come nor the bundle names (`unused::left_over`).
- **In wasm** the ring of rollbacks frees as it goes (`run_wasm.mjs --rollback-ring`), and `wasm_refusals.mjs` has what cannot be freed.
- **One string, one number:** a unit test (`one_string_is_one_uuid`); that a record targets a fighter of somebody who has yet
  to come needs `addEntity` read from the record to matter.
- **Records, each by itself:** `tests/records.rs`, and the scenes `mission_ship_*` against TS.
- Plants: 82 to 95 and 99 to 125.
- **Group 2's:** peers' numbers used again, with the ships read from the records: `who_comes_gets_the_numbers_of_who_left` (`tests/interned.rs`), and `pilots.sh`.

### 11.6 The same log read again

**It adds nothing.** Each table looks for an equal row first. That holds for `calls` and `carried` too, which are filled as a bundle
loads.

- `forget_after` takes back every table (`Data::tables`, one list, whose length `reused.rs` counts), the peers' kinds of fighters, and the few switches
  that a ship can turn on. `tests/interned.rs` compares all of it: every fixture log read four times, one refused at its last record, and records in three orders.
- A client that reads its whole log again decodes the ships of the ticks not yet confirmed again, at about what as many ships of genesis cost to load. `InputLog::read_on`
  and `unused::free` are there to do it once.
