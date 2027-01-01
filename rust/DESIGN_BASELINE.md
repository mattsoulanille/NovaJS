# Loading a TS baseline of a room in play

Ruled by the hub: Rust must load what a TS server sends a late joiner, as a step of its own behind group 2
(`DESIGN_DERIVE.md`; "DERIVE" below). Approved once, before group 2 was built; **brought up to date on `0bd5b1ca`, when all of group 2 stood, and
approved again with the additions marked in 2.7, 6 and 7. Built: steps 1 and 2 (7.1).** Synthetic data only. **[M]** measured, **[R]** read in the source only. The measurements of section 4, of 3.2 and the two
plants in TS are from `fb04a89c`; TS has changed in nothing they rest on. **All seven steps are built; sections 1 to 3 say what was found before, and "as built" what came of it.**

## 1. Summary

- **3 of the 106 baselines of the last two surveys load as they are** [M: 1 of 70 of the fuzz harness on `0042cd53`, 2 of 36 of real clients on what became
  `394cf819`]. All 103 others play to the end with TS's digest once what is refused is taken out of both. So the steps are right; what is missing is a reader.
- Group 2 took away more than half of the reasons (1.1), but nearly every baseline has a pilot who once pressed a key, and most have a shot in flight. So the count
  moves only when the last of a baseline's reasons goes: most of it at step 6 of section 7. Each step before has scenes of its own.
- **A TS late joiner is the same as a peer who was there** [M, section 4]. No state that matters to a step fails to cross, the
  weapon clocks included. #480 is about the *digest*, which leaves them out, not about the baseline, which carries them.
  So there is one behaviour to match, and no TS bug was found.
- The hard part is not the shots in flight but **what was born in the baseline's own tick**: it lacks a dozen parts until the next step (3.2).
- For all that is refused and can happen in play, the engine has the state and its steps play it; none needs a new system. What stays refused is in 2.6, each with its reason.
- Writing a baseline from Rust is described (section 5) and assumed nowhere.

### 1.1 What group 2 has done for it

| Refused when this was first written | Baselines that had it, of 95 | Now |
|---|---|---|
| a name of somebody who is gone (`lastShot`, targets, `turnTo`, group, leader, `DamageAttribution`, `aggressor`, `boarder`) | 92 | read everywhere, with the number the room gave it (DERIVE 6.4) |
| `AggressionComponent` and `SentHail` of a pilot | 37 | read |
| a fighter out of its bay | 32 | read |
| `NpcState.strayFrom`, `strayStart`, `strayLast`, `pacifiedFrom` | 28 | read |
| a record of -0, a pilot who moves over into a prize, a ship without `ControlledBy` in a record | 1 to 21 | read |

Also there now: `wire.rs` decodes 115 components just as TS's codecs do and says no to what they do not take (`wire_shapes.mjs`); `player/arrival.rs` reads a ship from its encoded form;
`derive` makes what is not sent, for every hull and at any time; `known.rs` compares each component of an entity with what the engine holds of it, field by field, so nothing is lost without a
word; and the data of a room have every shïp, wëap and oütf, so a hull that a baseline brings needs nothing more.

**What was left when this was approved** (nothing is now): `ShipControlState` (97 of 106), shots and beams (77), `RoomSpeed` (63), a ship exploding (9), `ShipOfferSpentComponent` (3), a fighter flying home (2),
a person without `Booty` (1), `WormholeWindow` (1), and what no recorded baseline had but the scenes do: `NpcSpawner.gateArrivals`, whatever was born in the tick, blasts.
Of the fuzz harness's, 52 also have a ship that no client can send (2.6).

## 2. What a baseline holds

The server answers a join with `catchUp`:

| Part | For the simulation | In Rust |
|---|---|---|
| `baseline {tick, snapshot}` | the state behind that tick | this step |
| `records` | every record of the log behind the baseline's tick; a later one, however late, comes as to everyone | read already |
| `tick`, `settled`, `timeline`, `request`, `unclocked`, `roomSpeed` | nothing: clock and transport. The speed a step uses is the `RoomSpeed` entity | stays with the caller |

The snapshot: the entities **in the order of the world's map**, the singleton, and three resources: `time`, `random`, `idFactory`. Nothing else in a TS
world changes in a step [R: `SIMULATION_RESOURCES`; M: every resource of a joiner's world compared, section 4]. No event waits between two steps.

Every component falls in one of these. The full table, each with how it crosses, whether it is hashed, on what it was seen and with which
fields, is made by `node rust/ts_harness/baseline_parts.mjs <.room files>`, into `rust/out/baseline_parts.md`: 88 components in 247 recorded baselines.

### 2.1 Room and stellars

| Part | Status |
|---|---|
| singleton, `Planet`, `PlanetData`, `MovementState`, `MultiplayerData`, `AnimationComponent`, `TumbleAnimation`, `ProjectileFireTime`, `RoomRules`, `NpcSpawner`, `AsteroidField`, `Asteroid`, `Debris`, `DefenseFleet`, `ReinforcementCall`, an armed stellar's weapons | read |
| `RoomSpeed` | read since step 3: the entity `room speed`, and no other, of a room that ever voted |
| `WormholeWindow` of a wormhole that a ship went through a moment ago (where it leads, the draw, until when) | read since step 3. Only on a wormhole, and only to one of its own ends (null if it has none), which play keeps to: those are the spöbs whose numbers stay for good |
| `NpcSpawner.gateArrivals`: NPCs on their way out of a gate | read since step 3. The engine keeps of each which entry of the table it was drawn from, and a baseline does not say; so it takes the first entry with the same düde and that shïp, or the same flët, which brings out the same ship. One that no entry brings is refused. At most 3 are staged at once; `parse_spawner` takes no list of more than 8, and `limits.rs` wants room for 3 more, so a load has at most 5, which play never reaches |
| `NpcSpawner`'s `awaitingEntrant`, `spawnBits` in mid-count | read; baselines of `player_room` (100) and `pilot_spawn_bits` (300) have them |

### 2.2 Ships

| Part | Status |
|---|---|
| hull, stats, movement, oütfs, weapons with their clocks, target, order, formation, payroll, missions and all a pilot carries | read |
| `ShipControlState`, `AnalogControl`: the keys and the stick as last told; they stay on a pilot from the first press on, held or not. Not hashed | read, into the keys the engine holds |
| `ShipExplodingComponent`: the time of a death under way, a pilot's too. Not hashed | read |
| the keys of `NpcComponent` | read, all of them |
| `ShipOfferSpentComponent`; `HyperspaceArrival` on an escort that followed a jump | read, on ships without a pilot too (`ShipOfferSpentComponent` on anything: a made-up accept marks whatever it names) |
| `SystemHoldComponent` | read |
| `BayFighterComponent`, `ReturnWhenTargetRemoved`, `Source`, `Owner`, `ReturnComponent`, `CollectableEscort`: a fighter out of its bay | read |
| `CollisionHitter` of a fighter flying home. Its hurt hull is not sent but made (`ReturningFighterHurtboxDeriver`), only with `CollectableEscort` | read. A hitter without `CollectableEscort` is possible (first row of section 4's second table), and then there is no hurt hull, as TS's joiner |
| `AggressionComponent`, `DamageAttribution`, `Boarded`, `SentHail`; `FuelHaggle` and `MercyHaggle` on the NPC that was asked | read |
| names of who is gone: `lastShot`, `aggressor`, `target`, `clearedBy` and others | read: a name, never a reason (DERIVE 6.4) |
| `PersComponent` without `Booty`: a person taken as a prize (`convertToEscort` deletes it); a person of another system's, who came along with a pilot | read: nothing is left to take. A `Booty` that is not that person's is refused |
| a clock in `WeaponsComponent` for a bay that is no longer mounted: a fighter that docks after its bay was sold leaves one (`dockFighter`) | read, and not kept: no wëap reads it, and a bay mounted again starts a new one (`bay_unmounted`). For any other wëap it is refused |
| `TargetIndexComponent`. Not hashed; decides which ship the next key press takes | read |
| `ShipPhysics`, `Cloak`, `CloakScanner`, `Iff`, `Repair`: **not sent**, made by the joiner | `derive` (DERIVE 4) |

### 2.3 Shots, beams, blasts

All read since step 6 (`systems/in_flight.rs`). The engine had them all in memory before, made by its own steps.

| Part | Status |
|---|---|
| `ProjectileData {id}`, `MovementState`, `ProjectileFireTime`, `Owner`, `Source`, `FiringGroup`, `TargetComponent`, `JamDecisionComponent`, `ShotFamilyBudget`, `SubCounts` (not hashed) | read, into `ProjectileExtra` |
| a shot's `Shield` and `Armor`: sent only if it was hit; else full, from the wëap | read; absent means full |
| `BeamData`, `BeamState`, `TractorShot` | read. A blast has a `TractorShot` too, once it has pulled somebody (7.3) |
| `BlastComponent`, `BlastRadius`, `BlastIgnore`, `BlastDone`, `CollisionHitter`, `CollisionVulnurability`, `ShipExplosion`. The first five not hashed | read. The engine keeps `Blast::origin`, the wëap or shïp it comes from, for the entity's name; TS has only the name (`X Blast`, `X Explosion`). Two wëaps may bear one name: then the first whose damage and radius fit. Nothing but the name is read from it later |
| `Projectile`, `Guidance`, `ProxFuse`, `ReturnToQueue`, `AsteroidData`, the blast's hull, and of a shot `MovementPhysics`, `CollisionHitter`, `CollisionVulnurability`, `VulnerableToPD`, `AnimationComponent`: **not sent** | from the wëap's or röid's data, as the engine's own spawn does |
| hit and hurt hulls: **not sent** | from the sheet; their pose is set in each step before anything collides |

### 2.4 Harmless, with the reason

| Part | Why nothing is lost by not reading it |
|---|---|
| `Stat`'s `changed` | a mark for the display; no step reads it |
| `ShieldFlash`, names for the player's dialogs | hashed only: kept as they are, for the digest |
| `ReturnToQueue` | TS's pool of old objects |

### 2.5 Refused by name

- A component neither read nor in 2.4. **A new one in TS fails here**, and first in `entrant_components` (DERIVE 10), which gets every kind of entity.
- An unknown *field* of a component that is read, in the same way: `only(v, keys)` for each.
- A hull, wëap or oütf without support (DERIVE 5): whatever is in a baseline is there already, so it fails the load like a hull of the first kind.
- Another build's baseline: that is the handshake's work (protocol version, `systems`, the data's fingerprint), before the engine sees it.

A refusal names every reason found, not the first: `load` goes on through all entities and gives the list.

### 2.6 Every component that the engine refuses today

`REFUSED` in `known.rs` (43), the 46 of the missions stage that a ship without a pilot may not have, and what the loaders say no to. A baseline is what a *server's* world holds, so what only
a display or a client sets is never in one.

**Ported** (state and systems are there, the reader comes):

| What | Step |
|---|---|
| `RoomSpeed`, `WormholeWindow`, `NpcSpawner.gateArrivals` | 3 (done) |
| `ShipControlState`, `AnalogControl` on pilots; `ShipExplodingComponent` on any ship; `HyperspaceArrival` on ships without a pilot; `ShipOfferSpentComponent` on whatever is there; `CollisionHitter` of a ship; `PersComponent` without `Booty` | 4 (done) |
| any of the parts that a `Provide` system gives, not there yet; a wëap in `WeaponsState` without its clock in `WeaponsComponent` | 5 (done) |
| the kinds shot, beam, blast: `BlastComponent`, `BlastRadiusComponent`, `BlastIgnoreComponent`, `BlastDone`, `ShipExplosion`, `SubCount`, `CollisionHitter`, and those of 2.3 that a ship may not have | 6 (done) |

**Refused for good:**

| What | Why |
|---|---|
| a ship with neither `ControlledBy` nor `DeathAIComponent` | play cannot make one (2.7); only the fuzz harness does. In TS nobody ends such a ship: shot down it stays, without armor. It is refused in records too, so a room that Rust runs has none |
| a hull, wëap or oütf that is not ported | as at every load |
| an unknown component, an unknown field, a value that TS's codec does not take, a uuid twice, more of a thing than its limit | a baseline that was damaged, or another build's |

**Not possible in play** (refused by name all the same, for a bad baseline may have it):

| What | Why not |
|---|---|
| on a ship without `ControlledBy`: `SystemLegalRecords`, `CombatRating`, `ActiveRanksComponent`, `AggressionSuppressGovtsComponent`, `ControlBitsComponent`, `CronStates`, `GameDate`, `PlayerNames`, `StrictPlay`, `NoRespawn`, `ShipPaint`, `StoredShips`, `DominatedStellars`, `PendingStellarSetStrings`, `PendingMissionNotices`, `PendingAutoAbortShips`, `SystemVisit`, `ActiveSecondaryWeapon`, `TurretAim`, `Autopilot`, `JumpRouteComponent`, `EscortOrders`, `EscortPayroll`, `ReinforcementCalls`, `StellarBribes`, `StellarHaggle`, `Boarding`, `GateArrival`, `SentHail`, `AggressionComponent`, `ContrabandScanned`, `BombFuses`, `ShipControlState`, `AnalogControl` | the client gives them to its pilot's ship, or a system does that asks for `ControlledBy`, for legal records or for the pilot who sent the input. Nothing takes `ControlledBy` off a ship [R: no `delete` of it in `packages/nova`], and whoever moves over into another hull leaves a new entity behind |
| `Planet`, `PlanetData`, `Asteroid`, `DecoyTargetComponent`, `WormholeWindow`, `ShipExplosion` on a ship | set on stellars, röids and blasts only |
| `AsteroidData`, `GuidanceComponent`, `ProxFuseComponent`, `ProjectileBlastHull`, `ReturnToQueueComponent`, `HurtboxHullComponent`, `SingletonComponent` | they have no codec: TS never sends them, the joiner makes them (2.3) |
| `ShipControlTick` | set and taken within one step |
| `AppliedOutfitsComponent` | has a codec; nobody sets it |
| `ShipControl` | the client's mark of its own ship, which it does not send: none of the records and baselines of the surveys has it |
| `AnimationGraphic`, `AnimationGraphicLoaded`, `BreakupAwaitingExplosion`, `CargoBox`, `CargoReadoutTime`, `ExplosionData`, `ExplosionState`, `GateAnimation`, `HitParticlesComponent`, `RadarTime`, `SecondaryExplosion`, `ShipDying`, `Spaceport`, `StellarAnimation`, `TrailEmissionCheckedComponent`, `TrailEmissionComponent`, `TrailParticlesComponent` | the display's |
| `PendingDeparture`, `PendingEscortCargo`, `PendingEscorts` | the spaceport's, on a ship that is in no room |
| `DeltaComponent`, `SystemComponent` | plumbing without a codec |
| the action `escorts` in a `ShipControlState` | the key opens a panel of the display, whose filter takes it out of what goes to the simulation (`display/escort_panel.ts`: "The simulation has no use for it.") |
| a `Booty` on whoever is no person, or with more in it than TS writes there: credits, and a grant of oütfs, a count and a chance | `spawnPers` alone makes one, and boarding takes out of it. A grant without its list `outfits` is refused with it, of one of the room's cast too |
| a ship with an id of this room that no ship gets (`<system>:projectile:<n>`, `beam`, `blast`, `shipExplosion`, `asteroid`, `debris`, `entity`), in a bundle or a record; and anything but a ship under an id that the room has yet to give | a room gives such ids to things that belong to no pilot, and only what a peer owns ever leaves its room and comes back (`reenter`); see "As built" for the ids that a ship can have. `limits::check_id` |

The claim (but for 2.7) is held by a check and not by this table: `component_sweep.mjs` has two more places, *a pilot and an NPC of a baseline*, and since step 6 a shot, a submunition, a beam, a blast and a ship's blast; it puts every component there is on each. TS takes
it (`restoreWireWorldSnapshot`), so for each the engine must give TS's digests or name it; its `--list` is to agree with the three tables.

### 2.7 No play makes a ship with neither `ControlledBy` nor `DeathAIComponent`

Every place in `packages/nova/src` that makes a ship entity, and every one that takes a component off one [R]:

| Where it could come from | What the ship has |
|---|---|
| a new pilot, or one out of a saved game (`player_start.ts`) | `makeShip`, then `ControlledBy`; `insertPlayerAndFleet` stamps it again at every entry, for a hull out of the shipyard or the hangar too. Only a client that never had a connection has no peer to name, and then there is no room to send it to |
| a hull bought, taken out of storage or swapped (`buildShipEntity`, `hullAfterSale`) | carries `PLAYER_STATE_COMPONENTS`, of which `ControlledBy` is the first |
| a peer who is gone, by leaving or by the server's time-out | until the server's `removePeer` the ship stays as it is, with `ControlledBy`. That input deletes it, its escorts and its fighters whole (`applyPeerDeparture`). From other ships of the peer it takes `MultiplayerData` only. Nothing in `packages/nova` deletes `ControlledBy`. Who comes back under another peer id is stamped with the new one (`restampEntity`) |
| the pilot's ship is exploding while the pilot is still choosing (a dialog, a prompt, the map) | it is the same entity, with `ControlledBy`. At the end of the explosion it is made whole in place, or, with `NoRespawn`, deleted whole |
| ... and is gone when the choice arrives | the input finds no ship of that peer (`findControlledEntity`) and does nothing; it makes none |
| the tick of a `shipChange` | `rehullShip` makes the new entity with `ControlledBy` and sets it under the same uuid in the same call. The old one is in no world any more. No step sees a state between |
| the tick of a capture, the pilot moving over (`tradePlacesWithCaptain`) | the new hull as above; the hull left behind is not the old entity but a new `makeNpcShip`, under the prize's uuid, or none if the escorts are full |
| the tick of a capture, the prize as an escort (`convertToEscort`) | the prize stays the entity it was, an NPC with `DeathAIComponent`, which is not among those it takes off. A pilot's ship is never a prize: the capture asks for a ship without `ControlledBy` |
| a hulk, a derelict | an NPC like any other, disabled; the components of its death stay |
| an escort let go (`letGo`) or sold | let go: `PlayerEscort` and six others go, `DeathAIComponent` stays. Sold: it is deleted |
| an escort's new class (`replaceEscortShipClass`) | the same entity |
| hires, stored ships as escorts, missions' ships, fleets, reinforcements, defenders, përs, traffic | all `makeNpcShip`, which sets `DeathAIComponent` |
| a fighter | `bay_plugin.ts` `makeShip`, which sets it |
| an escort out of a saved game (`restoreSavedEscorts`) | the encoded entity as it was. `DeathAIComponent` has a codec since 2026-07-07 and `makeNpcShip` sets it since 2026-07-18; escorts are saved since 2026-08-09. `withoutGameDataComponents` leaves out ship data and pictures only |
| the debug menu's NPCs (`makeNpc`) | has it |

**And seen:** none among the ships of the baselines recorded from real clients [M: 0 of 619 ships in 108 baselines; the fuzz harness: 440 of 3705 in 348]. The survey counts them each
time, in baselines and in records, and fails if a client's room has one (`report_rooms.mjs`).

## 3. How it extends group 2's reader

Group 2 left two ways in: genesis, dumped from a TS world with all it derived (`scene::load_entity`), and a record's ship in its encoded form (`arrival.rs`: `wire::decode`, then the same
`load_entity`, then `derive`, then `known`). **A baseline goes the second way**, for every kind of entity. What that needs:

| | Stands | To do |
|---|---|---|
| **3.1 Unit** | `arrival.rs` reads one ship; `travel::load_world_entities` the room's things, from genesis' form | one loop over the snapshot's entities, the kind by its marker (`Ship`, `ProjectileData`, `BeamData`, `BlastRadius`, else the room's), each decoded by `wire.rs`. Kinds that are not read yet say so by name |
| **3.2 A part not there** | a record's ship may lack them, and `provide_at` gives them in its first step. "genesis ship lacks ..." is an error | a baseline's ship may lack some and have others: `provide_at` takes each part by itself. See below |
| **3.3 The verdict** | a load fails, a record's input is dropped; a string names the ship and the reason | a baseline's load goes on through all entities and gives the list |
| **3.4 Names** | done | |
| **3.5 Codecs** | `wire.rs` has the 115 of the serializer | the 14 that `snapshot_policies.ts` gives by hand (`setWire`), most of them passed on **unchecked** in TS. So here Rust is the stricter one: each gets a shape of its own, and what does not fit is refused by name |
| **3.6 The data** | a bundle has the tables and the room | the tables stay; `statics`, `order` and `genesis` give way to `baseline` {tick, entities, singleton, the three resources}. Both at once is an error |

**3.7 What a joiner's bundle must have, besides the baseline.** **A joiner's bundle MUST have every shïp, wëap, oütf and gövt of the data, with their hulls, whatever the baseline names.** That is a condition on whoever writes it.
**The engine does not hold them to it: a gap is silent until a record needs the row**, so the writer or the handshake has to check it (below). The baseline is not enough to tell which rows are needed. It names much by id, but a blast says only what
it is called, though its ship is long gone; a bay's fighter, a submunition or a hull's stock lie one step behind what it names; and any later record can bring any shïp, wëap or oütf. A row that this peer alone lacks would have it alone refuse that
record. (`DESIGN_DERIVE.md`, "Need / Today / Change", has it so for every bundle.)

| Table of the bundle | Rows | What of a baseline asks for it |
|---|---|---|
| `gameData.Ship`, `.Weapon`, `.Govt`, `hulls.spriteSheets` | **all** the data have; the sheets of all shïps and wëaps | `Ship`, `ProjectileData`, `BeamData`, `SubCount`, `WeaponsState`, `Govt` by id; the target's hull; a wëap's submunitions; a bay's fighter; **a blast's or explosion's wëap or shïp by its name alone** |
| `gameData.Outfit`, `weaponOrder`, `outfitOrder` | **all** in the list of ids, and those that a shïp's stock names and no list has (`<wëap>:builtInWeapon`, `:builtInAmmo`; the others of these the engine makes itself) | oütfs aboard; a person's gift; what a hull brings with it |
| `systems`, `law` (systems, ränks, jünk), `junk`, `otherIds` | **all** | routes, records of other systems, ränks, cargo of any kind |
| `planets` | every spöb whose entity is in the baseline | `Planet`, `PlanetData`, a stellar's picture: they cross as `{id}` |
| `encounters.asteroids` | the röids of the field, of each rock and of each box in the baseline (a box may be left of a röid that is none of the field's), and all their fragments, and theirs | `Asteroid`, `AsteroidData`, `Debris`: they cross as `{id}` or by the picture's owner |
| `encounters.spawn`, `.reinforcements`, `defenseFleets`, `systemGovt`, `systemInterference` | of this system, as whoever opens the room makes them | the spawner's tables, which a baseline has by reference |
| `system`, `instance` | which sÿst it is, and what the room's own ids begin with | every uuid that the room makes |
| `fixedDeltaMs` | the length of a tick, the same for all peers | the clock |
| `systemOrder` | the systems of the last stage, in the order of slices.json | which stage it is: a baseline is refused in any other |
| `turnedAway` | whom the room turned away, if a Rust peer has said so: TS's baseline has no place for it (7.2). Without it an empty list | - |
| `allFlags` | never, but in a test of the flags (`sim::flags`) | - |
| `rules` | the engine limits of every `limits` rule (`ENGINE_LIMITS`); which is in force the baseline's `room rules` say. (A bundle of old has the caps of that one alone, in `rules` and `travel.shipCaps`, and cannot follow a room that sets the other.) | - |

What a baseline names of somebody who is gone, a uuid, needs no row (DERIVE 6.4).

What the engine sees of a row that is missing: if the baseline needs it at the load, a refusal that names it. If not, nothing: `gameData` with rows cut out that no entity asks for loads as before, and the peer parts from the others at the
first record that needs one. The writer checks that the tables are whole (as many rows as the data's lists of ids have), or the handshake does; that all peers have the same data is the handshake's (the fingerprint).

A bundle for a measurement must have them too (6.3): one with a fight's own shïps alone loads several times as fast.

**3.2, measured** [M]: over six scenes and up to 2,500 ticks each, a baseline taken in the tick in which

- a **fighter, a respawn or a reinforcement** came lacks twelve parts: MovementPhysics, WeaponsComponent, hull, picture, fire time, the stats and others (32 ships);
- a **shot** came lacks AnimationComponent and its fire time (4,460 shots); one that a dying shot let go has no hurt hull either (229);
- a **blast** came lacks its fire time (273).

One tick later they are there. None of the 247 recorded baselines had such a ship: one is taken every 1,800 ticks, or when a peer resyncs. So `provide_at` must not only run for
these but take each part by itself, and the fire time is the next tick's, not the baseline's.

The order of the entities in the snapshot becomes `insertion`: it is what TS's queries sort by, and every step's outcome depends on it.

**Rust's own state** that no TS baseline has:

| State | At load |
|---|---|
| the flags word | from the hulls and oütfs there, as at every load (DERIVE 5). The design had the wëaps of the shots there too: not needed, for no flag depends on the wëap of a shot in flight |
| the input buffer of `sim_wasm` | as at every load. The design had it changed, so that a shot would get no column in it: not needed, for a shot's id is one that the room gives (`UuidKind::Minted`), is never among `genesis_names`, and those alone get columns |
| `turned_away` | empty. TS never drops an input for want of support, so in a room TS runs there is nothing to name |
| `World::pilots`, `aggression`, `haggles`, `control_ticks` | from the pilots' and ships' components, by the reader |
| `absent` clocks | WeaponsState with a wëap that WeaponsComponent lacks: the tick after a change of oütfs. The other way round, a clock without its wëap, only a bay that is gone leaves one (2.2) |
| `outbox`, `events`, `removed`, `fault` | empty |
| the rollback history | starts at the baseline, as TS's does |

## 4. What a baseline does not carry

Asked: whatever a TS baseline leaves out must behave as for a TS late joiner. So a TS room that kept running was compared with a TS world that
joins it, through the real Avro wire and the client's own restore: every component and resource, hashed or not, and the order of the entities; at once, one
tick later, and 120 to 300 ticks on (`ts_harness/joiner_state.mjs`).

| Baselines | Compared at once | Played on |
|---|---|---|
| recorded, of real clients and the fuzz harness, at most two of a room | 95 | 95, for 300 ticks |
| of 187 of our 189 scenes (not the two that only measure speed), every 7 ticks | 61,654 | 432, for 120 ticks: evenly spread, and from ticks where something differs |

**The digests never differ.** What does differ, all of it:

| What | On joining | Then another state than the peers'? | In the digest | Can it change play? |
|---|---|---|---|---|
| hurt hull of a fighter that was flying home and then got a jump order or landed with its pilot while disabled: Return and CollectableEscort go, hitter and hull stay | the deriver asks for CollectableEscort, so the joiner has no hull | yes, until the ship is ordered home again or goes | no | no. It is a `return_escorts` hitter, and all who hear of its hits want something the ship lacks: CollectableEscort, a shot's, a beam's or a blast's data, debris [R]. Same digest over 120 ticks [M] |
| hurt hull of a shot let go in the baseline's tick | the joiner has it already | for one tick | no | no: the room's provider makes the same one before anything collides [R, M] |
| a hull's pose | made from the movement | until the next step | no | no: set anew before anything collides |
| `LegalGeography`'s tables | empty, filled when first asked | yes | no | no: a cache of the game's data |
| `StagedWeaponIds`, its order | in the order staged | yes | no | no: a warning for developers |
| counters of caches, `Stat.changed` | as new | yes | no | no |
| `<RRK>`, the rank last given: a variable of the process | unset | yes | no | no: only text reads it [R] |
| the rollback history | starts at the baseline | yes | no | no: what is older than the baseline is settled |

**Carried though not hashed (#480):** `WeaponsComponent` (the clocks, bursts and reloads), `SubCounts`, `TargetIndexComponent`, `ShipControlState`,
`AnalogControl`, `ShipExplodingComponent`, the blast's parts, both collision sets. A joiner has them right. The danger of #480 is another: *if* one were lost,
no digest would tell until a shot is fired or a key pressed. So they are the first plants of section 6, and Rust's check compares them
themselves and not by digest.

One artefact came up and is out of the numbers: a scene's `gravity` option writes a value into `PlanetData` that is not in the game's data, and
`PlanetData` crosses by reference, so the joiner has the data's. No play can do that. With the same gravity in the data nothing differs [M]; the tool, and the
test of section 6, put it there.

**TS bugs this shows: none** (one came later: PROGRESS.md, a joiner's submunitions), so there is no new repro. Two notes for whoever works there: the fighter's leftover hull is a trap for the next listener
of collisions; and `ReturningFighterHurtboxDeriver` would match the room if it asked for the hitter alone.

Not covered: state in variables of a module, which both worlds of one process share. The ones in `nova_plugin` were read: caches and scratch, and `<RRK>`.

## 5. What writing a TS baseline from Rust would take

Not part of this step, and not assumed by it: it touches the wire and wiring Rust into the game, which are Matthew's to decide.

- **Most of it is there.** The digest already walks every hashed component in TS's own form and key order (`digest/components.rs`). A second sink that
  writes values instead of tokens gives the serializer's encoding for all of them. The 12 that are not hashed have a wire codec each and need a writer by hand.
- **Not from state alone:** names of blasts; `undefined` against absent; `-0`; the order of Maps that Rust keeps sorted, where TS's order shows on the wire but
  not in the digest. The last is the risk: a list of such Maps comes first.
- Rust would give the JSON-safe snapshot, and TS's code would make Avro of it: no second codec.
- **Questions for Matthew** (8): the handshake compares `systems`, which Rust would have to state. Who is right when the two disagree?
- Test: write, let TS's joiner restore, compare as in section 4. The tool takes it as it is.

## 6. Tests

### 6.1 The joiner against the peer who was there

Three worlds play the same log from the baseline's tick T to the end of the room: TS, which was there from the start; TS's late joiner, from the baseline; Rust, from the same baseline. Where the room
can be played from its start, Rust also plays it from there.

| Check | Passes when |
|---|---|
| **at once** | all components equal those of TS's joiner, hashed or not (`known.rs` against its whole world), and the order of the entities |
| **digest** | the same at **every tick from T to the end of the room**, against the TS that was there |
| **the whole state, Rust against Rust** | the joiner's `state_by_name` equals that of the engine that played from the start: at T, one tick later, and at the end. It has what no digest has (clocks, keys, `SubCounts`, collision sets). What may differ is a list: that of section 4, and `turned_away` |
| **rollback and late records** | both rollback kinds and both of the late log, native and wasm, all flags on: the same digests and end state. No record comes late for a tick before a baseline (7, as built), so the earliest one there can be takes the room back to the baseline itself. Rollbacks and late records are counted, none 0, among them one back to T itself and a record for T+1 that comes late; a record for a tick up to T is no longer asked for |

### 6.2 On which baselines

| Set | Which |
|---|---|
| **recorded** | every baseline of every room of the survey, `--baselines all`: the client's sessions and the fuzz harness. Nothing is taken out but the ships of 2.6's first row, counted, and only in rooms of the fuzz harness |
| **the scenes, evenly** | every 7 ticks, over all scenes: loaded and compared at once. 5 of each scene, and one from each tick in which a kind of entity was **born**, are played on as in 6.1 |
| **the scenes, at random** | for every scene 3 ticks drawn from a seed, played on to the end of the scene with rollback and late records. `tiny.sh` does it with four scenes that it names and four that its seed draws, a new seed each run, which the output names, so that a failure can be had again; all scenes go through `scene_baselines.mjs` before a hand-back, for TS plays each of them several times over. The soaks of `tiny.sh` have joiners too |
| **the moments in flight** | `--at flying`: 23 moments of a shot, a beam or a blast (`flying.mjs`), each looked for in every scene, and the table says in how many it was: the ticks of a launch, a hit, an expiry and a split; a shot whose firer is gone, was taken, has another hull, or whose id a fighter has since; a beam whose firer goes in the next tick; a blast that has hit somebody, or pulled somebody |
| **the inputs that bring or change a ship** | a baseline in the very tick of each kind: an arrival, a capture both ways, a new hull, a mission's ships; and one right before it, from where the input itself comes late (`--at ships --late 1`) |
| **two joiners** | two Rust peers from baselines of two ticks of the same room, the second joining while the first rolls back: the same digests from there on, and the same whole state at a dozen ticks, the last with them. It counts what came late, how often the first went back and who joined while it did, and none may be 0; a room that has no record so late in it is told apart, and so is one without two baselines that are whole. Built with step 5 (`two_joiners.mjs`, and in `scene_baselines.mjs` for every scene with two starts that match as they are); with shots from step 6 on, and over the recorded rooms in step 7 |
| **ids that come again** | `take_ids.mjs`: in any scene, ships that are there renamed to ids that the room gives to a ship of its own later, drawn from a seed; against TS at every tick, and with `scene_baselines.mjs --ids 0` for joiners of a room whose count went back to 0 while its ships stayed. `tiny.sh` does it with four scenes and its seed |
| **real systems, local only** | `real_joiners.mjs`: systems drawn by a seed, with their own traffic; joiners at the ticks in which a ship, a shot or a blast was born, at the moments in flight and at random. Its files stay in `rust/out` |
| **the soaks** | in `tiny.sh`: joiners at random ticks of each soak's room, alone and together |
| **real data, local only** | baselines taken in play from rooms on stock data and on the installed data: the four real fights of `bench/real_bench.sh` and a sample of systems, drawn by a seed, ticks of birth included. Refusals: hulls and wëaps that are not ported, counted; any other fails. The files stay in `rust/out/`; the committed text says only that it was done |

**Counts, none 0**, or the script fails: baselines with a shot, a guided one, a beam, a blast, a ship's explosion, a submunition with `SubCounts`, a damaged missile; a newborn ship, shot and blast; a fighter
out and one flying home; a ship exploding, a pilot exploding; a key held, a stick held; a lapsed name of each field; `RoomSpeed`, `WormholeWindow`, `gateArrivals`; an offer spent, a person without `Booty`,
an escort with `HyperspaceArrival`; a clock absent.

**The known list** of `report_rooms.mjs` lost a row with each step, and a room with a reason that is on none of its rows fails. 'Baselines in mid-play' is gone from it. What may still be taken out of a room without failing the survey
is one thing: the ship of 2.6's first row, in a room of the fuzz harness.

### 6.3 Load time

**The hub measures**, on a quiet machine, what `load_time.mjs` prints (its head says how): first after step 4, a baseline of 110 ships without shots (`wings110` at tick 3); again after step 6, the same fight with them. In ms, and as ticks of catching up with the room's clock at 1x and at 2x: the tables, which a page loads once (DESIGN_TABLES.md); the room on them, and what of it is the baseline; the ticks
that the room has gone on meanwhile; the catching up through them. **A joiner's time is counted from the room's text being there, with the tables loaded.** Beside it the whole bundle in one text, the first six rollbacks of a first room and of a second one beside it,
the bytes of the baseline, and the memory with the tables, one room and two: while a baseline loads beside a running room there are two of all that is a room's, and wasm
gives no memory back. The hub sets a limit from the first figure. The same for the full one of the local fights, whose figures stay local.

**How far a joiner is behind** is not the load alone: a baseline is of a settled tick, so it is a second old when it is made (`SETTLE_WINDOW_MS`: 60 ticks at 1x, 120 at 2x), and up to 30 s more if
it is not made afresh. The script counts the second.

**Both sides have the same data, all of them** (3.7). `load_time_ts.mjs --data installed --make` makes the start of a real fight, from the `scene.json` that `real_probe.mjs` leaves, which says in `patches` what of the records the fight has otherwise; `load_time.mjs`
tells how many shïps, wëaps and hull sheets a bundle has. Both print what is done already when their clock starts. While it runs `load_time.mjs` keeps only texts: a bundle taken apart in the same process is garbage that V8 collects in the middle of the load.

### 6.4 How a bad baseline ends

**One of two ways: refused, or it plays.** Never a trap, never a void tick. A trap would take the running room with it, as they share an instance; so the two claims are one test.

1. **Refused:** `load_bundle`, or `load_room`, gives 1 and `last_str` says why, a line for each reason, with the entity's uuid, the component and the field. The caller keeps the room it has and may ask the server again; what a client then does is no matter of the engine.
2. **Before anything is made room for**, `intake.rs`: numbers, lists, depth and names within their limits, as in a record; entities at most as many as the caps let a room have.
3. **All of it is read into a new `Scene` with tables of its own**, never into the running one, whose `Data` numbers names and holds pools. `install` puts it in place as the last thing, when every check has passed.
   (Reading into the tables of the running room is not planned: it would give up just this. The game's tables are apart from the room's, though, and shared: `load_room` makes only the room's
   own, and nobody can write to the others. [DESIGN_TABLES.md](DESIGN_TABLES.md).)
4. **What the engine cannot tell:** a baseline that is well formed and wrong, with an entity in another place or another order. It plays, and the digest that the server sends tells, as in TS.

| Test | Passes when |
|---|---|
| **a refused load leaves the running room alone**: `wasm_refusals.mjs`, **step 1** | a room in play is sent bundles that are refused at each stage of the load, the last check too: a good bundle of a big room with one bad entity at its end, so that memory has grown and moved meanwhile. Also between a tick's inputs and its step, and many in a row. After each: `state_hash` and digest unchanged; every slot of the ring restored has its own hash; then 200 ticks with rollback and late records beside a twin that saw no load, same digests, same drops; and memory grows no more after the third refusal of a kind |
| the same with **baselines** | from step 2 on: every step adds its refusals to that list, a bad one of each kind that it reads |
| **broken baselines**: `tests/broken.rs` | its good bundles get a baseline with every kind of entity of 2.2 and 2.3 (`broken_fixture.mjs`). Each field missing, wrong or huge, as the test does already; and new: entities in a wrong order, a uuid twice (the same kind, and another), a name where the thing itself is wanted. A refusal, or it plays; a uuid twice is always refused. Native, and a drawn part of them in wasm, there beside a running room |

### 6.5 Plants

Numbers from 411 on; each to be caught by the row it belongs to: WeaponsComponent, SubCounts, TargetIndex, the keys, the stick, the time of exploding, `CollisionHitter`, BlastDone and BlastIgnore each left out without a word; the entities
in the order of their uuids; a newborn ship given its parts at load; the fire time of a newborn shot set to the baseline's tick; a damaged missile made whole; a gone shot's name
numbered as a new one; `idFactory` one off; the flags word left at 0; `gateArrivals` emerging a tick late; an exit window that is over taken as open; a person without `Booty` given one; the check for a uuid twice taken out; a length believed before its entries
are counted; `install` before the last check; a load that reads into the running room's data. In TS two were run: without WeaponsComponent the joiner's digest parts
in the first tick after a shot; without TargetIndex no digest ever parts, only the compare of components sees it [M].

### 6.6 What may look otherwise in two peers of one state

A peer who was there and one who joined have the same digest, and yet some of what the engine holds tells how it came to be so. `ts_harness/plain_state.mjs` names each such field and lets that alone pass, only at a tick at which both have one
digest; `two_joiners.mjs` compares by it, `scene_baselines.mjs` and `survey.mjs` say at their end in how many comparisons each was needed, and `plain_state.mjs --check` (in `tiny.sh`) has what lies just beside each one still show. **Whoever writes
a new reader of one of these has to look here first**: if it can see the difference, the exception is over. "The digest" is not named again as a reader: it reads all but those marked "no digest", and has the same for both.

| What | A joiner | Who was there | Who reads it, and why it is the same |
|---|---|---|---|
| `insertion_order`, `next_insertion` | counted from the baseline on | counted from the room's start | `uuid_index` and the snapshot, for which came first: the ranks are the same, and are compared. No digest of the number |
| `gate_arrivals` past `n_gate` | empty places | ships that have come out | nobody: `spawn.rs` and the digest go up to `n_gate`. No digest |
| `flags` | of who is there | of who ever was there | the systems, which take the longer way with a flag and the same state by it (`flags.rs`; every scene is played with all of them on). No digest |
| `pilots`, their order | as the ships come in the baseline | as they came | all look a pilot up by uuid, or ask if there is any (`reputation.rs`, `npc.rs`, `credit.rs`) |
| `aggression`, whose first | pilot by pilot | as things happened | `player/aggression.rs`, by the pair of victim and aggressor, of which there is one, or by a predicate on one entry. The order within one victim's is TS's and is compared |
| `haggles`, whose first, and the two kinds of one ship | ship by ship, fuel before mercy | as they were asked | `hail.rs`, by ship, pilot and kind, of which there is one. The order within one ship's of a kind is TS's and is compared |
| `live` (a mission's ships), which mission's first | mission by mission | as they came | `missions/mod.rs`: `departure` goes mission by mission, all else asks for one ship of one mission. The order within a mission is compared |
| `NpcSpawner` `bits` | `Genesis`: the baseline's list | `Latched`, once a pilot came | `latch_spawn_bits` asks only whether it is `Absent`, which is compared. `tables` and the listed persons take `SpawnBits::set`, the same set of numbers: the digest has the numbers themselves, of either form |
| `FleetState.disowned` of a ship that no bay launched | None: TS has no `MultiplayerData` there, and nothing says that it had | Some(true) | `is_sims` alone (`sims`: a new room's seed, a pilot's own fleet, whose ship it is), which asks for `launched` first; `launched` is from the ship's birth and is compared. Of a ship that a bay launched it is compared |
| `FleetState.owner` of a fighter that a bay launched, whom a peer called `sim` captured | None: `sim` is what TS calls the owner of a fighter that is nobody's, and the load cannot tell them apart | Some, that peer | `owned_by`, `is_sims` and the digest, which take a peer of this name and none for the same (`SIMS`), and compare the word. `launched` and `disowned` are compared, and any other owner. No scene has it: run by hand, a joiner from before the capture beside two from after it, records late, three seeds. The server gives UUIDs as names |
| `hurtbox` of a fighter that flies home no more (its carrier is gone: `OrphanedBayFighterSystem`) | None: `ReturningFighterHurtboxDeriver` makes one only beside `CollectableEscort`, and that went with the carrier | still the one it had on the way, moved along | `collision_system`, which looks for who is within it and would tell both; the one handler a ship has for that asks `returning` first (`collectable_escort_ai`), and `shot_never_strikes` leaves out hits that no handler would do anything with. `start_return_home` writes it anew. Run, not only read: taken off, made a point, or a circle of 700 px in every room that has one (`bay_return`, and four random ones), also with every ship open to it so that 494 hits came of it: the same digests at every tick, and the same told to the display. `returning` and `hit_types` are compared, and the hurtbox of one that still flies home. TS's two peers differ in the same way |
| `hurtbox` of a fighter that was called home in the tick of its launch | Some, its hit box: `ReturningFighterHurtboxDeriver` | None: it had no hit box yet when `startReturnHome` made one of it, in TS as here | `collision_system`, which then tells the fighter that it touches its carrier; `collectable_escort_ai` docks it only with a carrier whose picture has no width, every other by its distance (`BayDockRange`). So with such a carrier, which no data file has yet shown, a joiner's room of TS would part from the others' (`PROGRESS.md`, "TS bugs found"). Let pass only this way round, and if the other's hurtbox is the hit box |
| `PlayerState.calls` beside `reinforcement_day` | the list has the call from here too | the list that they came with, or none; the latest call from here is `reinforcement_day` alone | `calls`: the digest alone, which makes one list of the two; that list is compared, with its days and its order. `reinforcement_day`, which `consider_player_call` reads, is no exception: the text itself has it, and it is compared there, for the digest cannot tell None beside a list that has the call from here (which neither a load nor play makes) from that call's day. A second call sets the day in both, and TS's Map leaves it in its place |
| `PlayerState.stellar` with no key set | Some, all None: `PlanetTarget` is `{}` there | None until a target was chosen | `player/nav.rs`, `control.rs`, `hail.rs`, `world_input.rs`: they take None for all None (`unwrap_or_default`), or look for a key that is set |
| `Blast.origin`, the number of the wëap or shïp | the first whose name, damage and radius (or mass) fit: TS has only the entity's name (2.3) | the one it came from | the digest alone (`entity_name`), for the name, which is the same: two of one name. Weapon or Ship is compared. **A reader to come** is whatever would draw or sound an explosion by the wëap or shïp it came from: it must not take that from `origin`, since a joiner may have another row of the same name there. TS's joiner knows only the name either. Scene: `blast_twins` |
| a group in which nothing is set, and which place a group has | not made | kept, once made | `group()` by field; the few that ask only whether there is one (`rescue_wait`, `save_extra`, `track`, `player_disabled`, `collectable_escort_ai`) then find nothing set. `flags.rs` asks it for `ESCORTS`: see `flags`. `player` is never empty |

- **No other reader of `calls` is there, but one is to come:** TS keeps the list with the pilot (`save_game.ts`), and takes it along in a jump. In play TS's client does that from its own ship. Should Rust ever write a pilot, a save or a baseline (5), it has
  to write the list that the digest makes (`reinforcement_calls`), not `calls`.
- **How it was looked for:** every field of the groups and of `World` that a load fills was read against what play does with it, and in the kept starts of all scenes each joiner was compared with a peer who was there, a tick after its baseline and to
  the end. `calls`, `haggles` and the color in a ship's explosion came of that (0 here then, 0xffffff in TS; it is TS's now, and no exception); `two_joiners.mjs` does the first comparison by itself now.

## 7. Build order

Each step alone: pushed with its scenes, its plants, full parity, both rollback kinds, `tiny.sh` and soaks. "Fails before" is run on the commit before it. A scene's baseline is taken by the harness at the ticks its `baselines` names;
the scenes named here have the state in play already [R], and the ticks are found when the step is built. What stands in no scene gets a new one.

| Step | What | Fails before, passes after | Lines, about |
|---|---|---|---|
| **1** | **A refused load leaves the running room alone** (6.4), shown for bundles. No reader changes. If it finds something, that is fixed here | plants: `install` early; reading into the running data. It passed at once: `install` was the last thing already. So the plants show that it can fail (411 to 424: the room let go first, its world, a table, the ring and each of its marks, the log, the way back) | 100 |
| **2** | The way in: the harness hands over the snapshot itself; `baseline` in the bundle; one loop, the kinds, the list of reasons; the 14 codecs, each value checked by us, for TS passes them on: a broken one is refused by name; the room's things that genesis reads already. `scene_baselines.mjs`, with random ticks, and the three places of the sweep. **It lets in only what loads today** | `browser-work_330765_004` at 3603 and 7206 and `fuzz-cases_251597_005` at 1841 (the 3 of today), from the snapshot and no longer from a dump of TS's joiner; `small_room --moved`, all 6 | 450 |
| **3** (built) | The room: `RoomSpeed`, `WormholeWindow`, `gateArrivals` | baselines of `player_room` (speed), `player_gates` (wormhole), `ai2_gates` or `spawn_gates` (staged at a gate). Recorded: the row `RoomSpeed` gone from the survey (63 baselines), `WormholeWindow` too | 150 |
| **4** (built) | Ships: keys and stick, exploding, offer spent, `HyperspaceArrival`, a fighter flying home, a person without `Booty`. The measurement of the load time is ready, without shots | `browser-capture_304194_001` and `_005` at 1801 (keys alone; **17 of the 36 of real clients have no other reason**), `_004` at 1801 (exploding), `browser-fate_304221_001` at 1801 (offer), `_006` at 3601 (person); scenes `bay_return` (home), `player_controls` (stick), `player_death`; an escort with `HyperspaceArrival` gets a new scene if `arrive_by_jump` has none | 250 |
| **5** (built) | What was born in the tick, ships: parts one by one, absent clocks | baselines at the ticks of birth of `spawner_fleets`, `travel_respawn`, `reinforcements`, `bay_launch_dock`; of `outfits_many` behind the change of oütfs; in the tick of each input that brings or changes a ship (6.2). No recorded one had it | 250 |
| **6** (built, 7.3) | Shots, beams, blasts, submunitions; newborn shots and blasts. New `baseline.rs`; `fire_projectile`, the beams and the two blasts split into "from the data" and "from a shooter". (The input buffer of `sim_wasm` needed no change: 3.2) | `browser-raid_319833_004` at 7212 (shots alone), `_002` at 3604 (beam), `_001` at 5407 (all at once); `fuzz-cases_251597_004` at 1301; scenes `flying_subs`, `guided_sub_nearest`, `real_sub_nearest` (submunitions), `beams`, `ship_explosion`, `flying_tractor`, `real_tractor`, `missiles110`. (`submunitions` was named here and shows nothing: who shoots in it are puppets, and at a joiner's they stand still) | 450 |
| **7** (built, 7.3) | The gates: survey with `--baselines all`, the rows of the known list gone, soaks with a joiner; `tests/broken.rs`; the last set of 6.2; `dense110`'s baseline for the hub to measure | every recorded baseline of today, and those of a survey with a new seed, with nothing taken out but the ships of 2.6's first row | 350 |

The recorded rooms are those of the survey with seed 1 as it lies in scratch; they are not committed. So each step also has its scenes, which are, and `small_room.mjs --moved` in `tiny.sh` gets what the step reads
(it leaves out the shots today for that reason alone).

**As built, 3 to 5:**

- **What a newborn ship lacks is not made at the load.** The engine's own first visit gives it in the next tick, as TS's provider does. The checks of a load want a whole ship, so they get a copy of the room in which
  `derive` has completed it; what is played is the ship as it came. The same way the dump of TS's joiner is read (`nova_sim same-room`).
- **A clock without its wëap** is taken for a bay alone, with the values that `dockFighter` gives it, and forgotten: TS starts a new one when that bay is mounted again. All else of the kind is refused.
  The trace of a scene leaves that clock out as well (`scene_world.mjs`, `leftOfABay`: only one with those very values, and only a bay's).
- **A person has one of two forms, and what they are says which.** Whoever is of the room's cast, by id, name and subtitle, with what a person of the cast can have in play (all of their booty, all but the gift, or none), is an entry
  of the cast and what is spent of it. Everybody else has it all written down: id, name, subtitle, what credits and what gift are left. So two peers have one state of one person, however each came by it.
  Who loses some of what they had by a capture, or their gift, can become an entry of the cast by that (`encounters::one_form`, scene `person_one_form`).
- **A captured person who still has their booty is loaded with it.** `convertToEscort` has deleted `Booty` since the commit that made the component, so we know of no version of TS that saves one [R]; but TS reads what a save says, and so do we:
  the gift goes to whoever boards first, and it is gone with the next capture (scene `person_saved`, by record and in a baseline).
- **The count of ids may be behind an id in the room**, and a TS server can send that. `IdFactory` starts at 0 whenever a server starts or a room that emptied opens again, while a peer who comes back brings their fleet under its old uuids
  (`simulation_bridge_host.ts`, `reenter`), prizes named `<system>:npc:<n>` and
  deployed fighters named `<system>:bay:<peer>:<n>` among them. When the count gets there, TS puts the new ship under the uuid that is taken: the old one is gone, and the ship has its place in the order. The same happens here
  (scenes `ids_come_round`, `fighter_ids_come_round`). So whoever makes an entity asks `World::insert` where it is, and never takes the last one for it.
- **A fighter can take the id of a ship that is still to fire in that tick**, for `WeaponsSystem` both launches and shoots, or the id of its own carrier. TS found the ships when the system began, so the old one has its turn; but it fires by
  uuid, and a ship made in this tick has no picture yet, without which nobody fires. So nothing comes out of the old one's turn, and here it has none: the fighter that is there now has no `weapons_local` before the next tick.
  If a turret has looked for prey earlier in that tick and the old ship was some, it stays prey for the rest of the tick, as it was (`onCandidateAdded`: the new one has no `VulnerableToPD` yet), but TS asks by its uuid whose
  flock it is in, so of the new one (`point_defense::displaced`, `now_there`; scene `pd_fighter_ids`).
- **Fixed on main for play** (#499): a fleet that comes back to a room on another timeline gets fresh ids for whatever that room could give again. A pilot's own fighters keep theirs, since these name the old connection, which no room uses again. The simulation's rule stays.
- **Where a ship gets its uuid**: every place in TS's sources (`packages/nova`, client and host included; read, not shown). So none has the id of a shot, a rock or an `entity`, and `limits::check_id` refuses nothing that a server has:
  - a pilot's first ship: `v4()`, `client/game_session.ts` (`startup`). Through a gate or a jump, after a landing and in a new hull (`client/transit.ts`, `client/docking.ts`, `missions/mission_ship_change.ts`) it keeps that.
  - escorts that jump, land or come out of a save with their pilot: a new `v4()` each, `spaceport/landed_escorts.ts` `prepareCarriedEscorts` (`mintUuid`, which is `v4` in `client/system_entry.ts` and both places in `client/docking.ts`)
  - hired escorts: `v4()`, `client/fleet_insertion.ts` and `client/fleet_ledger.ts`; one taken out of storage: `v4()` in `spaceport/hangar_dialog.ts`, and a new one as it lifts off
  - a mission's ships: `v4()`, `client/fleet_insertion.ts` at the lift-off, and `client/game_session.ts` twice, for a mission accepted in flight and for one that a set string starts (`missions/mission_accept.ts` puts them in by the record's uuid)
  - a debug button's enemy: `v4()`, `communication/simulation_bridge_host.ts`; `server_main.ts` `addEnemy` (a console): `v4()`
  - NPCs, persons, fleets, reinforcements: `ids.next('npc')`, five places in `spawn/npc_spawn_plugin.ts`; a stellar's defenders and those of a tribute: the same, `spawn/defense_fleet_system.ts`
  - a bay's fighter: `ids.next('bay:<peer>')`, or `bay:sim` for an NPC's, `escorts/bay_plugin.ts`
  - a prize that a pilot takes as an escort keeps the prize's (`npc` or `bay:*`); one that they move over into gets the pilot's, and the old hull the prize's (`encounters/boarding_plugin.ts` `tradePlacesWithCaptain`)
  - a fleet that enters its room again after a lost connection keeps what its ships have, `simulation_bridge_host.ts` `reinsertBatch`: the only way in for an id that a room has made, and those are of ships
  - not in a room that anybody plays: `communication/determinism_harness.ts`, `simulation_test_fixture.ts`, `snapshot_benchmark.ts`, `spaceport/ship_build_world.ts` (`ship`)

  **A pilot's ship never has an `npc` or `bay:*` id** [R, all of `packages/nova/src`, tests aside]. `ControlledBy` makes a ship a pilot's. In the game's code four places set or keep one, and none gives it to another uuid:
  - `client/player_start.ts` sets it on the ship that `client/game_session.ts` (`startup`) then puts in under a `v4()` made on the spot. A new pilot and a **save** alike: a save tells the old uuid of the ship (`SaveData.playerUuid`,
    `client/player_save.ts`) only so that what named it can be renamed.
  - `client/fleet_insertion.ts` `insertPlayerAndFleet` sets it on `player`, under `playerUuid`. It has three callers. The two in `client/docking.ts` (**lift-off**, and out of a gate) give `docked.uuid`, which is the uuid that the pilot's ship had as it landed;
    a hull bought or taken out of the hangar meanwhile goes under that too. The one in `client/system_entry.ts` gives the uuid that `client/transit.ts` took from the ship that left (`data.uuid`, `docked.uuid`), or the `v4()` of the start.
  - `nova_plugin/missions/mission_ship_change.ts` `rehullShip` copies it to the new hull, with all that is the pilot's. Its two callers in play put that hull under the pilot's own uuid: the change of ship by a mission in the same file, and
    `nova_plugin/encounters/boarding_plugin.ts` `tradePlacesWithCaptain` (**moving over into a prize**): `entities.set(pilotUuid, hull)`. The old hull gets the prize's uuid and is a new `makeNpcShip` without `ControlledBy`. **Back again** is the same
    swap once more, so the pilot's uuid stays where it was. At a spaceport (`spaceport/mission_session.ts`) the hull changes under `docked.uuid`.
  - `communication/peer_identity.ts` `restampEntity` gives a ship that has one its pilot's new connection, and leaves the uuid alone. So a **fleet that comes back** (`communication/simulation_bridge_host.ts` `reenter`, `reinsertBatch`) is put in under the uuids it had:
    prizes and fighters under the room's, the pilot under their `v4()`.
  - A **capture** as escort (`convertToEscort`) sets `PlayerEscort` on the prize and no `ControlledBy`. A **respawn** changes the ship where it is (`PlayerDeathSystem`).

  A client that made its messages itself could send one. It is refused by name, in a record (`arrival.rs`) as in a baseline.

  `IdFactory.next` has no other caller with a ship; its other kinds are `projectile`, `beam`, `blast`, `shipExplosion`, `asteroid` and `debris`, and nobody calls it without a kind (`entity`).
- **In the tick of an input:** `scene_baselines.mjs --at ships --late 1` takes a baseline right before and right after the first input of each kind that brings a ship, takes one away or changes one, and has every
  record after it come late, so that the room goes back to the baseline itself.
- **No record comes late for a tick before a baseline** [R]. The relay takes baselines of settled ticks only and logs nothing at or before one (`rollback_relay.ts`, "TWO TICKS"), and a joiner is sent the records after it.
  The log that the engine gets counts its ticks from the baseline, so an earlier one has no number there.

The proof that the running room is untouched is step 1, ahead of every step that lets a baseline in, and is asked again in each.
Nothing is added to `World` or to a snapshot, so nothing should get slower in play; the A/B at the end shows it.

| Risk | Answer |
|---|---|
| **newborn entities**: the engine may give a part at spawn that TS gives a tick later, and hide it today because nobody looks between | the scene baselines at the ticks of birth, compared at once |
| an unhashed part wrong, found long after | compared itself, at once, and Rust against Rust at the end |
| the 14 codecs, which TS does not check: Rust refuses what TS would take | what a TS server writes is what its own steps made; the evenly spread baselines of all scenes go through them |
| a full room takes so long to load that the joiner never gets level | measured as soon as step 6 stands, not at the end of 7; what to do about it is asked then |
| a blast whose wëap cannot be told from its name | damage and radius are in the baseline and are read from there, never from the wëap; of the wëap only the name is ever used. Since a bundle has every wëap and shïp (3.7), there is always one that bears the name and fits. If none does, the bundle is damaged or of other data, and the load is refused |

**Ruled by the hub:** the ship with neither `ControlledBy` nor `DeathAIComponent` stays refused, on the terms of 2.7. In the rooms of the fuzz harness these ships are taken out of both sides
and counted. No recorded baseline is left out without a named reason; the list of reasons is what the hub sees. Handed back in three parts: steps 1 and 2; 3 to 5; 6 and 7.

### 7.1 As built, step 2

- **`crates/sim/src/baseline.rs` makes of a baseline what a genesis bundle says of a room**, and `scene::load_into` loads it as one. So there is one loader, and each check it has holds for a joiner.
  What is wrong with the clock, the counts or an entity goes into a list, a line for each reason; the load ends behind the last entity. What ends a load at once is told behind that list.
- **Every value goes through its codec** (`wire::decode_of_snapshot`). The 14 components that TS sends by hand and takes unread have their shapes in `snapshot_shapes.json`; what does not fit
  is refused by the names of entity and component. So is a component that comes twice, by the other codec, or with a key twice in its Map; a uuid that comes twice; a clock that is not the baseline's;
  a random state that is not four numbers; a baseline beside a genesis.
- **Boxes adrift (`Debris`) were refused at every load**, of genesis too, which no scene had shown: `known.rs` did not know the two parts that each has alike. They are read now, and in a baseline their picture
  says whose they are; by name and commodity alone two röids can be alike.
- **An armed stellar was refused in every baseline** until the review of this step: its picture crosses as `{owner, id}`, and where its guns are is read from the picture itself. It is now taken from the
  spöb's row in `planets`, as `PlanetData` is; a picture of anything but its own spöb is refused. The component sweep had pilots and NPCs of a baseline and no stellar.
- **The harness hands over the snapshot, not a dump of TS's joiner** (`replay_rooms.mjs`), as it is once it has crossed the game's codec (`wire_baseline.mjs`). It also dumps that joiner, and `nova_sim same-room` compares the two rooms as Rust has them: all of the state, by name.
- **`scene_baselines.mjs`** makes a room of any scene, whatever its slice, draws ticks from a seed, sends the baselines through the game's own Avro codec, and plays each to the end of the scene: every digest against
  TS, then wasm, the rollbacks, and records that come late. What a scene has of its own and a joiner would not know, a stellar's gravity or its defence fleet, goes into the data. With `--measure` it takes out what later steps will read, and fails for everything else.
- **`wasm_refusals.mjs`** sends a running room fifteen baselines with a fault each, most of them in the last of more than a hundred entities.

### 7.2 What is loaded somewhere, and what only comes to be in play

A box adrift and an armed stellar were refused at the load, and every scene passed: a scene makes such things itself, or has them in a genesis, where they look otherwise. `ts_harness/load_coverage.mjs` asks for it:

1. Every place in `packages/` that makes an entity is listed with the kinds it makes. A new one fails the check until somebody says what it makes.
2. TS plays every scene. Each kind of entity with each component it ever has must be in a baseline that the engine loads and has as TS's joiner (`load_cover.json` says which), each kind also in the genesis of a scene.
3. Whatever a codec of TS knows, component, field or mode, must be there too, though no scene has it. What is not has its reason in the file, and a reason that no longer holds fails.

`component_sweep.mjs` puts every component on each of the room's own things as well, and loads each as it is. So it came out that a stellar with an `Asteroid` or a `ReinforcementCall` was taken, and
played otherwise than in TS: an entity that is two of the room's things is refused now. No play makes one.

What neither sees is parts that are odd only together. For that there is `scene_baselines.mjs` over all scenes: it found that a carrier with a clock for its bay alone was refused (scene `grant_folded`, plant 461).

Two of the scenes that show each (`--table`), and how many there are:

| Kind | At genesis | In a baseline |
|---|---|---|
| asteroid field | accept_of_anything, adrift (24) | accept_of_anything, blast_radius_negative (7) |
| asteroid | accept_of_anything, adrift (24) | accept_of_anything, blast_radius_negative (7) |
| box adrift | accept_of_anything, adrift (5) | accept_of_anything, ai2_miners (3) |
| NPC spawner | ai2_spawn_cloak, ai2_spawner (36) | ai_types, caps_days (14) |
| reinforcements | ai2_attack_calls, blast_radius_negative (14) | blast_radius_negative, fleet_reinforcements (4) |
| room rules | cap_refused, flying_cap (3) | player_room, rules_fleet |
| room speed | none: the relay says it in a record, once there is a vote | player_room |
| stellar | accept_of_anything, adrift (321) | ai2_legacy, accept_of_anything (69) |
| singleton | accept_of_anything, adrift (321) | ai2_legacy, accept_of_anything (69) |
| beam | none: nobody has fired yet | accept_of_anything, arrive_arsenal (12) |
| blast of a ship | none: no ship has blown up yet | escort_orders_by_hail |
| blast | none: no shot has gone off yet | ai2_legacy, ai_types (17) |
| submunition | none: nor has a shot burst | blast_radius_negative, beam_subs |
| shot | none: nobody has fired yet | ai2_legacy, accept_of_anything (50) |
| armed stellar | ai2_stellar, ai2_stellar_guns (11) | blast_radius_negative, rules_fleet (3) |
| stellar with a defence fleet | ai2_defenders, caps_leave (10) | ai2_defenders, defense_stand_down (4) |
| hypergate | ai2_gates, ai2_nowhere (18) | blast_radius_negative, fleet_gate (6) |
| wormhole | accept_of_anything, adrift (23) | accept_of_anything, ai2_miners (6) |
| pilot | accept_of_anything, ai_types (169) | accept_of_anything, arrive_bomb (46) |
| NPC | accept_of_anything, ai2_attack_calls (285) | ai2_legacy, accept_of_anything (67) |
| person | caps_cross, caps_odd (11) | capture_contest, mission_boarding (8) |
| a fleet's lead | blast_radius_negative, escort_capture (7) | ai2_boarding, ai2_plunder (13) |
| ship in formation on an NPC | beam_subs, blast_radius_negative (40) | blast_radius_negative, capture_contest (16) |
| a stellar's defender | ai2_defenders, bay_defenders (7) | ai2_defenders, defense_stand_down (4) |
| reinforcement | ai2_holds, ai2_spawner (5) | blast_radius_negative, fleet_reinforcements (3) |
| a mission's ship | blast_radius_negative, caps_live (25) | arrive_past, blast_radius_negative (17) |
| miner | ai2_miners, bomb_miners | blast_radius_negative, ai2_miners |
| an NPC's fighter | none: no bay has launched one yet | blast_radius_negative, caps_full (12) |
| a player's fighter | dock_and_sell | arrive_arsenal, caps_days (9) |
| hired escort | accept_of_anything, caps_cross (38) | accept_of_anything, capture_contest (17) |
| captured escort | caps_magazine, caps_payroll (9) | arrive_past, capture_ai_types (15) |
| a debug button's enemy | ai2_legacy, mission_jump_in | ai2_legacy, mission_jump_in (3) |
| disabled ship | accept_of_anything, ai2_attack_calls (76) | ai2_legacy, accept_of_anything (44) |
| hulk | ai2_derelict, blast_radius_negative (30) | blast_radius_negative, hulk_own_escort (12) |
| exploding ship | none: no ship has been destroyed yet | ai2_legacy, accept_of_anything (33) |

**What this cannot see:**

- a component that TS can put on a kind of entity while no scene or recorded room does;
- two parts that are at odds only together;
- that something is **absent**: a list with an entry too few, a component that others of its kind have. The carrier with a clock for some of its wëaps was such a case;
- a value, but for the modes; and what is inside a Set, or deeper than one level: of a list of records, of pairs or of a Map it counts the fields of the records, and nothing of what these hold;
- on whom a field is: `.Component.field` is shown by any entity that has it;
- in a file of the sources with several places that make entities, one swapped for another: it counts them;
- what comes and goes within a tick; an entity made in other words than the check looks for.

## 8. Open: for Matthew to decide

- **Whom a room turned away (`World::turned_away`) has no place in TS's baseline.** For a room that TS runs, an empty list is right: TS turns nobody away for want of support. In a room that Rust
  runs, a joiner without the list lets in ships that all others turn away, and is out of step from then on. So does a TS peer there. It would take a new field on the wire, thus a new protocol version. Until
  then `tests/fleet.rs` `a_joiner_without_the_list_is_out_of_step_for_good` shows what happens; `a_late_joiner` shows that a joiner who gets the list is in step.
- The handshake compares `systems`, which a Rust peer would have to state; and who is right when the two disagree.

### 7.3 As built, steps 6 and 7

- **`systems/in_flight.rs` reads a shot, a beam and a blast** out of `flying`, the list that `baseline::unfold` makes of them. What the baseline does not send comes from the wëap, as the engine's own spawn has it. What was let go in the
  baseline's tick lacks its fire time and its picture, and gets them in the next, as TS's providers give them.
- **A blast can have a `TractorShot`**: `KnockbackSystem` sets it on a blast at its own first pull, as on a beam or a shot (nothing passes from the shot to its blast). The first commit of step 6 refused a room with one. No drawn tick met it; `load_coverage.mjs` did, which asks for each component on each kind of entity.
  2.3 had it on beams and shots only.
- **A pilot's ship under an id of the room's own** is refused by name (`limits::check_id`): it is a `v4()` and stays the pilot's in every hull they come to fly, a prize's too ("Where a ship gets its uuid").
- **A bundle with a list `flying` of its own** is refused: only a baseline tells what is in flight, and it is made here.
- **The load was made cheaper, without a cache and without leaving a comparison out**: a baseline is taken apart in place, since `json!` had copied every ship twice; a component is not copied before its fields are replaced; the links
  between systems are looked up. What is refused, and with which words, was compared between the engine before and after, over the bundle itself, each of its keys and
  the baseline's, and a drawn part of all other places of seven baselines, each broken in eleven ways; what both load has to be the same room, at once and after two steps (`refusals_alike.mjs`).
- **`load_time.mjs`** tells the load and the catching up apart, with the worst run beside the median, and what part of the time that the game has for a tick one takes. It fails if a joiner does not catch up in the ticks there are.
  `load_time_ts.mjs` has the same of TS's own joiner, and makes a start in the middle of any scene.
- **The survey compares two peers of each recorded room** (`two_joiners.mjs`), the first from the room's start where it matches as it is, the others from its baselines. Not compared, and counted: rooms with one start only, and those that the
  harness's ships were taken out of, for each start had them taken out where it began, and so they are no longer of one room.
- **The moments of `--at flying`** are what happens (a shot launched, about to hit, its firer gone) and, since the review of step 6, what the values can be: a beam on a ship, a rock or a shot; an NPC's turret beam, whose `countRate` is 30; each
  way a jammed shot flies; a shot at a shot or a rock; a shield below zero; a family budget that is used up; as many shots as the room lets in; whose shot it is; a blast in its second tick that hit nobody, one that passes
  over nobody or over a rock, one of no firing group, one that pulls and one that brakes; a beam that pulls and one that brakes; a shot hit in its shield alone or its armor alone, of which only that crosses; a shot at its own firer; a firer
  that is disabled or was taken. `flying_subs`, `flying_tractor`, `flying_cap`, `flying_shield` and `flying_taken` are there for those that no scene had. A submunition's `Source` is always gone, for a shot that splits ends with it: that is no moment of its own.
- **A shot's target can be gone.** TS clears whatever names somebody who goes (`TargetRemovedSystem`), and that once, as they go. A shot fired in the tick right after still gets them for a target, from its wëap, and keeps them for good:
  `ai2_miners` (a rock), `bay_ammo` (a fighter), `player_flock_jump` (a ship that jumped). It is rare: five of our scenes have it.
- **The harness plays only against its own checkout's TS** (`own_checkout.mjs`, which every script that imports nova imports first; `tiny.sh` checks that they do). With another checkout's `node_modules` linked it does not start,
  nor with a `dist` that was built from other sources than are there.
