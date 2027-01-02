# The Rust engine in the game

`rust/` holds a second engine for the simulation, compiled to wasm
(rust/README.md). This is what the game itself has for it. It plays only on a
page whose address asks for it; nobody else loads or waits for any of this.

## Playing on it

### How to start it on this computer

Needs node 22 with npm, and Rust: `rustup` from <https://rustup.rs>, then once
`rustup target add wasm32-unknown-unknown`. In the folder of the checkout:

```sh
npm ci
npm run build
(cd packages/nova && npm run build:rust)
cd packages/nova
PORT=8470 NOVA_DATA_PATH="<the folder with your Nova Files and Plug-ins>" node dist/server.js
```

(In a git worktree, `scripts/setup_worktree.sh` does the first two and links the game's
files. Leave `NOVA_DATA_PATH=...` out then.) When it says
`listening at port 8470`, open

**<http://localhost:8470/?engine=rust>**

and play as ever. A small label at the top says "Rust engine". Another address or port has
other pilots, since the browser keeps them by the address: to play one of yours, use Export
in Open Pilot there and Import here. After any change to the checkout, build both again.

### What works

Played in a browser on the Rust engine, input for input the same as on the standard one,
with the same pilot at the end: flying, shooting, hails, landing and lift-off, buying
outfits, trading, taking missions at a mission computer and from a ship in flight,
finishing one and being paid, trading the ship for another, launching fighters, boarding
and capturing a ship, hiring one, orders to escorts, jumps with a fleet, a hypergate and
a wormhole, being disabled and destroyed and the new ship after it, twice the speed, a
page in the background. Also plundering a disabled ship, own fighters that come back into
the bay, start again, are lost or land with the ship, a cloak on and off (as another player
sees it too), and breaking rocks and scooping up what comes out.

Also played: three and four players in one room, each on an engine of its own, one on a bad
line, one who leaves and one who comes late, and rooms of six; three and four who jump
together with their fleets, or go through a gate, to where somebody is already: all had the
same system all along, and nobody had to take it anew but who was made to break down. A
second player on a bad connection, and connections that break off, also while docking and
lifting off (no ship was lost).
And a pilot with a mission, a hired escort and a history, brought in with Export and
Import: that one lands, lifts off and jumps with its escort as on the standard engine.

And two hours on end, with 75 jumps and 40 landings, and two hours with a fleet of 24
escorts: no system holds more memory on the last visit than on the first ones. The engine is
kept from one system to the next, with the memory that the biggest so far needed (25 to 30 MB
there), and gives it back when that worker ends.

That was with the made-up data of the tests. On the real game's data, stock and with
plug-ins, a script has played for some minutes from one system to the next: fights,
landings, missions taken, escorts hired, outfits, trade, jumps; also with a pilot brought in
by Export and Import, who had missions, an escort and a history. In a bigger ship it also
plundered what it had disabled, called its fighters back, broke rocks, and with a scoop
bought there took up what came out.

**Not covered yet:** on the real game's data, all that is not named there; more than six
players in a room; an evening of more than two hours; a graphics card, a phone, Firefox and
Safari. Your own game files (instead of the server's) are never played on Rust.

**On a slow computer, at twice the speed, in a fight,** a few more pictures come late (more than 25 ms after
the one before) than on the standard engine: with the made-up data and the processor slowed down four times about
10 in 10,000 against 7. Rare on both, and at the edge of what the measurement can tell. What the page waits for the
engine, it waits much less often on Rust.

**What can be lost** if the engine breaks down AND your connection breaks off before the
room is back (a second or so): up to 14 ticks (a quarter of a second) of flying. The ship is then where it
was, a jump that you began in them is not begun, and fuel that was flowing in stops a little earlier.

What you **did** in them is kept, once: money, cargo, a hull, escorts and fighters that come, go, are released
or are to be sold, rounds that were fired (your escorts' too), outfits, what you took from a ship you boarded (its fuel too),
missions, control bits, ranks, legal record, combat rating, stored ships, planets that you rule, the date and the story's timed
events, the names of you and your ship, its paint, and who is on the way to help you. Not so:

- what was done in the very tick in which the engine breaks;
- what was done since the last picture. With the game in view that is a tick or none; in a hidden tab or on a slow page
  it is **anything you did in up to 14 ticks**. Cargo that you took in them is then in neither hold;
- what else changes about an escort, such as its name;
- what the late message that made the game go back does to your ship, such as another player plundering it;
- a deal that this late message makes void (somebody else had been quicker to take the cargo): you keep what
  you had seen yourself take, and so does the other.

Such a deal is then half done: the victim's cargo gone and not in your hold, or in two holds at once; a captured
ship gone and still owed to you; a fighter's round both flying and in the bay. While the connection holds nothing of this
happens.

### What sends you back to the standard engine

Something that the Rust engine does not know, a fault in it, or a page that cannot have
it at all. **The game goes on by itself, with the same ship, cargo, credits, missions
and escorts.** The picture stands still for a moment (0.1 to 0.7 seconds here, on a busy computer),
the label changes to "Standard engine (why?)", and a box says the reason:

> The Rust engine can't play this: ... You are now on the standard engine. Nothing was lost.

The page then stays on the standard engine until it is loaded again. To go back
yourself, open the address without `?engine=rust`: same pilots, standard engine.

### If you play alone

Nobody notices then if the Rust engine plays something otherwise than the standard one: a player
who is alone in a system is believed, also against the server's copy of it. To have it checked,
open **<http://localhost:8470/?engine=both>** instead. Your own computer plays both engines and
compares them at every checkpoint (one a second); at the first difference you are on the
standard engine, and the box has "Save the report...". It costs the speed that Rust gains.

### Where your pilot's copies are

You can save and play on: the browser copies a pilot before Rust plays it. The first copy,
from before its first session on Rust, always stays. Up to three later ones are kept beside
it, each from when a session on Rust began.

To take one back: title screen, **Open Pilot**, click the pilot, and under it "Bring back
the first, <date>: from before its first Rust session" or "Bring back <date>: from when a
Rust session began". It comes as a pilot of its own, "<name> (copy of <date>)"; yours stays
as it is.

A pilot's first session on Rust begins only once that is written to the disk. If it can't
be, you stay on the standard engine, and the page says so.

## More about it

The server says in its log whether it has the engine ("Rust engine: ..." or "No Rust
engine: ..." with the reason). Then

| Address | Plays on |
|---|---|
| `http://localhost:8470/` | the standard engine (TypeScript), as ever |
| `...?engine=rust` | the Rust engine |
| `...?engine=both` | both, compared: the player sees Rust's |

A small label at the top says which engine plays, on such a page only.

**The standard engine takes over whenever Rust can't play**, and the page says why
in one sentence: in the game's message line, and in a notice that stays until it is
closed. A click on the label brings it back. If it happens at the start (no
engine in the build, no tables, the player's own files, a pilot that can't be copied, no
room to join) the session begins on the standard engine. (A room that does not let the
page in, docs/byo_data.md, is none either: the page flies alone, on the standard
engine, and the notice about that says both; the other one is behind the label. It stays
on that engine in the systems after it too, also in one whose room would let it in:
reload the page to be on Rust again.) If it happens in the
middle of a flight the game goes back into its room, which takes a moment. The
picture stands still meanwhile, and the notice says what it waits for: the server's
state of the system, or, for as long as that is down, the connection. From
then on the page stays on the standard engine until it is loaded again. Only a
pilot that could not be copied is tried again at its next session.

**Nothing of the pilot can be lost.** Before Rust plays a pilot, the pilot is
copied: its save, its history and what it has discovered. There are four copies at most:

- the first, from before it was ever on Rust. It is never overwritten;
- up to three later ones. One is made at the start of a session on Rust unless Rust
  saved the pilot last (or a copy has it as it is). Rust leaves a mark beside what it
  saves. If the mark does not fit, the standard engine (or an import, a restored copy,
  another build) has saved the pilot since, or Rust has and its mark was lost: that
  can't be told apart. So the new copy is kept beside the older ones, and Open Pilot
  says only that it is "from when a Rust session began". If there are more than
  three the oldest goes, but never the newest one that is surely from before Rust
  (there was no mark at all). What the standard engine saved last is lost only if three
  later copies in a row are made without one of its own among them (two, if an older one
  is surely from before Rust). A lost mark is not the only cause of such a copy.
  Later copies are numbered above every one in the database, also after the clock has
  gone back, so that the newest is always known; the date that Open Pilot shows is
  the clock's when it was made.

A pilot's first session on Rust begins only when its mark is on disk; else the page stays
on the standard engine and says so.

A copy that this build can't read is never removed, and hides no older one that it
can.

To get one back: title screen, Open Pilot, select the pilot, and "Bring back the
first" or "Bring back <date>". It is added as a pilot of its own, named
"<name> (copy of <date>)", its file "<name>_copy_<date>.plt"; the played one and the copy stay. This works without
`?engine=` too. Deleting a pilot deletes its copies with it (the dialog says so);
one that was brought back is another pilot and stays. If another tab was copying
the pilot at that moment, its copy is cleared at the next start on Rust.

If a copy can't be brought back (its save is of a later build, say, or the storage is
full), the dialog says why and has a button "Save it as a file": the copy as it is
stored. Open Pilot's Import takes that file, as bringing the copy back would.

**What to send when something goes wrong:**

- the sentence of the notice, and the address of the page;
- on `?engine=both`: the file of the notice's "Save the report..." (both engines'
  hashes and all inputs since the room or the last baseline: rust/ts_harness
  replays it). The page has it only until it is closed or loaded again;
- if the notice begins with "Twice the Rust engine did not agree": its report, and the server's folder `desyncs`;
- the pilot as a file: Open Pilot, Export;
- the browser console's text, and the server's line about the engine.

How it is built: `client/engine_switch.ts` (the page's side),
`communication/engine_cores.ts` (the worker's), `client/rust_copies.ts` and
`client/rust_mark.ts` (the copies, and how it is told that a new one is due),
`SimulationBridgeHost.leaveCore` (the way back).

## What it is loaded with

Two JSON texts, in the format of `rust_engine/engine_json.ts` (`-0.0`, "Infinity",
Maps as pairs):

| | The tables | A room |
|---|---|---|
| Made by | `makeGameTables(gameData)` (`rust_engine/game_tables.ts`) | `makeRoom(world, {baseline})`, `roomText(dataId, room)` (`rust_engine/room_text.ts`) |
| Of | all of the game's data that the engine reads | one system: a world as `makeSystem` made it, that nobody has stepped, or a server's snapshot (`baseline`) with the world that has restored it |
| Named by | `dataId`, a hash of all the rest of the text | the `dataId` of its tables: the engine refuses a room of others |

`systemOrder` in the tables is the build's (`rust_engine/system_order.ts`): the
engine runs exactly the systems it was ported for, in that order, and refuses
the tables otherwise. A system that TypeScript has and Rust does without is
listed there with the reason.

A row that the data set lists and that is not there, or whose resource can't
be read (`BrokenResourceError`), is left out, named in `missing` and logged
where the tables are made (the server's log, or the page's console):
TypeScript plays without it until something needs it, and so does the engine.
Rows that every room needs (gövts, sÿsts, ränks, jünk) fail the whole. **Any
other failure** (a file that can't be read just now, memory that ran out) fails
the whole too, and is not kept: the next request makes the tables anew. Else
one bad moment would leave a ship out for as long as the server runs.

The two can be told apart because NovaParse has read all the files before it
parses anything: what fails while it parses a resource that is there is wrong
with the resource. The exception is memory, which is known by its message only
(`isOutOfMemory`).

The maker takes its rows from NovaParse, not from the JSON of the server's
other routes: that has lost `-0`, and its tables would have another `dataId`.

The harness (`rust/ts_harness/scene_world.mjs`) uses the same makers.

## Where the tables come from

`/gameData/engineTables.json`: the server's data, or on a page with the player's own
files theirs (docs/byo_data.md). The server makes them at the first request, in
slices of some ms (`server/breathe.ts`: its rooms run on the same thread), and
keeps them. `no-cache` with an ETag of the `dataId`, so that neither another data
set's nor another build's is ever taken for them.

## The wasm

```sh
npm run build                              # needs no Rust
cd packages/nova && npm run build:rust     # needs cargo and wasm32-unknown-unknown
```

`build:rust` writes `dist/rust/rust_engine_<hash>.wasm` and `dist/rust/engine.json`.
The server answers `/rust/engine.json` with that manifest, or with
`{"engine": null, "reason": ...}`, and serves the wasm at `/rust/<file>` for ever,
since its name has its hash. `rust_engine/fetch_engine.ts` asks for both, compiles
the wasm while it arrives, and compares its size and hash with the manifest's
(only the size on a page that can't hash: http from another machine).

`npm run build` without `rust/` makes the game without the engine. With half a
`rust/` it says in a sentence what is lacking, and `build:rust` does so with
either.

A wasm runs only with the build it was made for. The manifest says, and the
server and then the client compare with their own:

- `sources`: a hash of the Rust sources (`scripts/engine_sources.mjs`), which
  `npm run build` compiles into both. They lay out the memory that the client reads.
- `systems`: a hash of the system order. `build:rust` has the engine take tables with
  this order before it writes anything.

So after a change under `rust/crates`, or to the systems, both builds are to be
run again; until then the manifest says why there is no engine.

## What it cannot play

`whatRustCannotPlay(engine, tables)` (`rust_engine/unplayable.ts`) says in a
sentence for the player why a game can't be played on it, or nothing. It asks the
engine and has no list of its own. `load_tables` itself refuses only what would
leave the tables unreadable; that a weapon ends in a fighter, or releases more
than 8 kinds in a chain, it only notes, and refuses the first room that can hold
one. So the function loads the tables and then a room in which every shïp may
appear and every oütf be given. Run it before the first room, or on an instance
of its own: it leaves that room behind.

The engine names only the first thing that it refuses. So that a part that is
missing hides nothing, the function asks about the tables without the names
that lead nowhere, and gives the outfits to bare hulls where no ship is sound.
A refusal of another kind is told as "Something in this game's data is new to
the Rust engine".

Two things to know of the answer:

- **It refuses a game for an oütf that nobody can ever have**, if a weapon of
  that oütf is one of those. That is deliberate: whether a mission, a crön or a
  plug-in's shop ever gives it can't be told from the data, and a refusal at
  the start is better than one in the middle of a game.
- **A weapon that only an armed stellar has may stay unseen.** The room that is
  asked about has no stellars. The engine then refuses the room of that system
  when the player gets there, so whoever makes rooms must be ready for a refusal.

`rust_engine/engine_loader.ts` turns a refusal into an `Error` with the engine's
reason. When the engine itself fails (a trap), its memory is in no known state:
that is an `EngineBrokenError`, and that instance answers every later call with
it. Make a new one.

## Playing a room

The bridge host plays on a `SimulationCore` (`communication/simulation_core.ts`),
and is given a factory of another than TypeScript's:

```ts
const engine = await startRustEngine(module, tables);     // rust_engine/rust_core.ts
const makeCore = await rustCoreFactory(engine, world);     // or comparingCoreFactory
new SimulationBridgeHost(world, gameData, { makeCore });
```

One engine is kept from system to system and plays one room at a time. `world` is
the system as `makeSystem` made it. It is not stepped: it gives the room's
beginning, and new data (ships that come in, for one) is loaded with it. The next room
can only be asked for once the core of the last one is closed (`close()`): until
then the engine refuses, in the player's words. A closed core still answers, from
what it kept. A maker whose room another has replaced before it made a core refuses too.

- **The records stay in TypeScript.** The wasm gets those of one tick just before
  it plays it (`set_records`). It is never given the whole log.
- **The states** of the last ticks are snapshots in the wasm, each in a slot.
- **Frames are decoded in the worker**, so the page gets the same `SimulationFrame`
  from both engines and knows nothing of this one. Decoding costs about 0.03 ms a
  frame with 50 ships and 0.13 ms with 110. If the page decoded, it would
  save the posting of objects, about 0.4 ms a frame in both threads together with
  50 ships; that would need a second format on the page.

### One worker from system to system

A page with `?engine=rust` or `both` keeps its simulation worker from system to
system (`client/kept_worker.ts`), and in it the engine: the compiled wasm, its
instance, the tables and the answer to what it can play. A page on TypeScript makes a
worker for each system by the code that it always did, and knows nothing of this.

- **Each system has a channel of its own** (`openSystem`), behind it a host, a world and a
  cache of game data of its own. Leaving closes the channel, so nothing that is late for
  one system gets to another.
- **The worker closes the last system before it makes the next** (`leaveSystem`,
  `SimulationBridgeHost.close`): the core first of all. A join, a resync or a staging
  that is still under way comes to its end and does nothing. Nothing more is sent.
- **Leaving waits for nothing.** The page goes on with the change at once. If the worker
  has not answered when the next system wants it, 300 ms after it was told (one timer: a
  second in a tab in the background, a minute in one that was long there), it is ended and
  the next system gets a new one. So it is if its engine refused or broke down, if an
  entry failed, and when the session ends. Once TypeScript has taken over, every
  system has a worker of its own again.
- **The first worker is made while the title is up**, once that is drawn, so that the entry
  finds its engine started. It goes while the preferences are open and if the first
  system is TypeScript's. If it fails nobody hears of it, and the entry makes another.
- **What the modules hold outlives a system.** `communication/worker_module_state_test.ts` has
  the list of it all, with why each does no harm, and fails when something new comes: say
  there what it is. If it is no cache of what is the same in every system, reset it in
  `leaveSystem`.

### When it cannot go on

`refusal` then has a sentence for the player (below), and the host goes back into the
room on the TypeScript engine. The records stay, those of ticks that were not
played again too.

- **It says no.** An input that TypeScript drops too is dropped, and the log says
  so. One that this engine alone would drop is a refusal *before* that tick is
  played (`apply_as_ts`): silence there would be a desync.
- **It breaks down** (a trap). Nothing in that wasm is asked any more. The core takes
  out what the host may ask for (stamps and wire forms of all entities) and answers
  from there: `tick` is then that of the last time, and the records after it are all
  still to come. It does so every 15 ticks; before a rollback, while the engine is
  whole; and after a frame with a deal in it (money, cargo, a hull, a new escort or
  fighter, an outfit of the player's own ship), for the other half of a deal is with
  somebody else, or booked by the page. Ships that died in between are left
  out. While nothing is kept yet the answers are the genesis world's, or the
  baseline's that the room was loaded from: never an empty fleet, which would lose the
  player's ships. The next room gets a new instance.
- **It gives up in a rollback**, either way: the answers are those of the tick that the
  rollback began at, not of the one it went back to, or all that the player gained in
  between would be lost with the connection. They are of the way that was left, so the
  late record is not in them; `futureInputs` has those of its ticks that were never
  played. They are good for one thing alone: the player's own ships, for the host puts
  the standard engine in the core's place in the same call, and takes the room anew.
- **It throws all the same** (a fault of the wrapper). `communication/guarded_core.ts` stands
  between the host and every such core: whatever it throws is a refusal as in a
  breakdown, and it is played no more. Every 15 ticks, and whenever one comes, goes or
  dies, it captures this peer's own ships, and answers from there after a throw: the
  connection may go before the room is back, and the ships must be put in again. That
  costs about 0.03 ms a tick with eight ships.
- **The engine is called wrongly** (a fault of `rust_core.ts`: an empty slot, records between a
  tick's inputs and its step). That is told as a breakdown, for nobody in the room did it;
  the log has the engine's words. What must never be done with the engine stands at the head of `rust_core.ts`.
- **The page's own listener throws** (`died`, `checkpoint`, `event`). That is no refusal: the engine
  plays on, and the error comes out of the step, as with TypeScript.
- **On `?engine=both` TypeScript throws** beside Rust: that is a refusal with a sentence of its
  own, so that nobody looks for it in Rust.
- **The room has something else, twice.** When the relay finds that a page's state is not the
  room's, the page is rebuilt from the server's state (`handleDesync`). That helps if it
  missed something. It doesn't if the engine itself plays wrong: then it differs again a few
  seconds later, and the player would see another world than everybody else, for good. So
  the first time the page is rebuilt on Rust, and at the second time within **ten minutes** the
  same rebuilding goes back to TypeScript (`SimulationCore.giveUp`).
  - Ten minutes, because a fault that lasts comes back after some 12 seconds (25 if the relay
    has to wait for a slow player), one that needs
    some weapon or a jump within minutes, and two that are hours apart are more likely two
    accidents of the connection, which the standard engine has too.
  - It counts from system to system, for as long as the worker lives. After a worker had to be
    ended the count begins anew, and it takes one more.
  - What comes before the ten seconds are over that a page waits between two rebuildings, or while
    it is being rebuilt, or is said of a tick from before, doesn't count.
  - The notice has a report: the systems and ticks of each time with both digests, and the digests
    of all parts of the last state. It can't be played again (`replay_difference.mjs` says so);
    the server's folder `desyncs` has the states to hold against it.
  - **A sound page can be counted too.** The relay tells everybody when it convicts somebody, and
    not whom. A page whose own checkpoint happened to differ in just that message counts it, and is
    rebuilt, as a page on TypeScript is. Twice in ten minutes, and it leaves Rust for nothing. It is rare: in
    70 fuzzed rooms with bad lines no checkpoint of 4,877 differed by chance. So the notice doesn't
    say who was wrong.
  - **A wrong Rust page that is alone, or in the majority, stays.** The relay believes a lone page
    against the server's own copy (`loneClientCanonical`), and else what most have, the server's copy
    being one of them and right in a tie. So with one page in the room, or more pages with the same
    fault than the sound ones and the server together (two, if there is no sound one), it is the
    server's copy that counts as wrong, and the wrong pages play on.
  - On `both` nothing is given up: there TypeScript came to the same, so the cause is another.
  - Pages on TypeScript are rebuilt each time, as ever.

### What the player reads

The engine refuses in words for whoever works on it: ids, components, stages. The
log has them, and `EngineRefusal.detail`; the player never does. `rust_engine/refusal_words.ts`
makes the sentence by the kind of the refusal, so a new one in the engine needs
nothing there. If the engine should say something more exact to the player, its text is
"<A plain sentence> (<its own words>)": the player reads what is before the brackets.

| What is refused | The player reads |
| --- | --- |
| an input (every kind has its words) | Something about a ship that came into this system is new to the Rust engine |
| anything else in a tick | Something that happened in this system is new to the Rust engine |
| a system, as it is entered or taken over | Something in this system is new to the Rust engine |
| the game's data | Something in this game's data is new to the Rust engine |
| in any of these, too many of something | This system has more of something than the Rust engine can hold |
| in any of these, what is not in the data | Something in this system needs something that is missing from this game's data |
| what the engine itself has a sentence for, its own words in brackets after it | An escort carries an outfit that isn't in this game's data |
| a weapon whose shot ends in a fighter | This game's data has the weapon "Heron Gun", which releases a fighter where its shot ends |
| twice another state than the room's | Twice the Rust engine did not agree with the others in this room, or with the server's copy of it |
| a long chain of submunitions | This game's data has the weapon "Heron Gun", which releases weapons that release others, more than 8 kinds in a chain |
| tables of another system order | The Rust engine was made for another version of this game |
| a trap | The Rust engine broke down |

`node scripts/refusal_texts.mjs` (in `packages/nova`) lists every text in the engine's
sources with what the player reads; `refusal_words_test.ts` goes through the same list.

### Both at once

`comparing_core.ts` has Rust play what the player sees and TypeScript the same
beside it, and compares the digests at every checkpoint, after every rollback to
one and at the end of a fast forward. It also compares after every call where both are, how far
back they can go, and what a rollback answered. At the first difference it refuses
and hands over a JSON with the beginning, the records and both digests.

The history does not grow with the room. After 1,800 ticks a new part of it begins at a
checkpoint of TypeScript's that both had agreed on, and the last two parts are kept. So a
report may begin at a baseline and not at the room's start. With four pilots who
steer all the time it is 2 to 3 MB, however long they stay. A new part costs some 4 ms (13 at most
in 40,000 ticks), once in about 1,600 ticks: 0.003 ms a tick. A room that goes back again and
again without getting on begins a new part after 20,000 entries. If a report then does
not reach 1,800 ticks back, it says so (`shortened`). Which orders are not
compared, and why, is at `canonical` in `communication/core_comparison.ts`.

To play a report again:

```sh
cd rust && node ts_harness/replay_difference.mjs <file> [--wasm]
```

It costs what both cost together. `node scripts/rust_core_benchmark.mjs` (in
`packages/nova`) measures all three.

## Testing

* Specs: `client/engine_switch_test.ts`, `client/rust_copies_test.ts`,
  `communication/core_comparison_test.ts`, `rust_engine/*_test.ts`, `server/engine_routes_test.ts`,
  `server/breathe_test.ts`, `common/kept_promise_test.ts`,
  `client/byo/data_worker_answer_test.ts`, `scripts/engine_sources_test.ts`.
  Those that load the engine need `build:rust`.
* The specs of the room and of reconnects on this engine: `node scripts/rust_specs.mjs`
  (in `packages/nova`). `both` runs each host on both engines at once. `replay` gives
  what TypeScript's host was given to both, and compares state, frames, events and
  answers after every tick. It lists the specs that can't be run so, and why.
* A breakdown at any moment: `rust_engine/breakdown_test.ts` puts a trap into every
  export of the wasm (it asks the wasm which there are) at every moment of a room, at the core and
  at the host: each must end on TypeScript with the same ships and pilots.
* The guard of a core that throws: `communication/guarded_core_test.ts`.
* What the worker makes of `?engine=`: `communication/browser_worker_entry_test.ts`.
* Rooms at random, with late records: `node scripts/late_inputs_fuzz.mjs <from> <to>
  --cores=scripts/lib/rust_cores.mjs` (or `both_cores.mjs`). The room there is
  TypeScript's, and what each player got is played again on Rust.
* **Rooms of mixed engines at random:** `node scripts/late_inputs_fuzz.mjs <from> <to>
  --engines [--mode=churn|speed|resync|join|twox|server] [--report=<file>]`. Two to six
  players on TypeScript, on Rust and on both play live with the real relay, archive and
  hosts, on a clock of the script's own. They land, go to another system and back on the
  engine they kept, lose the line in the middle of it, stand still for seconds and give up at
  a drawn call, just behind a deal too. The same room is played on TypeScript, where the same
  players give up at the same call on a core that imitates this one's way out, and the mixed
  one must come out the same: every record of the log, every checkpoint told, what each
  host counted, the state behind every frame of whoever is on Rust, the world of each who is
  there at the end. And it is played on TypeScript with nobody giving up: who did must have what they
  have there, money, cargo, missions, escorts and rounds, or the log of their room must say
  why not (a pirate was there, a round was fired), and nobody else may take the room anew for
  it. What a room is held against, what is forced in it and what it leaves out is at
  the head of `scripts/lib/mixed_rooms.mjs`. A room that fails on TypeScript too proves
  nothing and ends the run with an error. `--plant=all` puts its faults in,
  each of which must be found; `--shrink=<fail_..json>` makes a failed room small;
  `node scripts/mixed_rooms_totals.mjs <file>..` adds up what was met, and how often.
  What it has not: a page, a worker's channel, a jump that is flown. The browser
  scripts below have those. Over real sockets: `node scripts/reconnect_fuzz.mjs <from>
  <to> --core=mixed`.
* One engine kept through many systems: `node scripts/kept_engine_check.mjs`.
* One worker kept through 200 of them, against a new one for each, and what its memory
  comes to: `node scripts/kept_worker_check.mjs [--engine both]`. What is under way
  as a system is left: `communication/left_system_test.ts`, `client/kept_worker_test.ts`.
* Whether these notice anything: `node scripts/rust_core_plants.mjs` puts faults
  into the wrapper, the comparison and the worker, one at a time, and names the check
  that must notice each.
* Headless: `scripts/rust_driven_browser.mjs trade|errand|travel|fight|wreck|plunder|bay|mine|cloak|models|gates|rooms|company|hops|doors`: one
  session of the real client, played again on each engine with the player's inputs on the
  same ticks: every checkpoint, every record and the save at the end are compared. An engine
  can be made to refuse or to break down on the way (`rust!no@captureShip`), after which
  everything has to be as if TypeScript had played all along. The wasm itself can break in
  any of its exports (`rooms` with `rust!trap@nova:129/load_room`: at a jump's arrival).
  `cut` loses the connection, `notice` is short, for what the page says to a refusal in
  the engine's words (`SAYS`). `veteran` makes a pilot with a mission, an escort and a
  history; `EXPORT=<file>` saves the pilot of a session as Open Pilot's Export does, and
  `PILOT=<file>` has every engine import that one and play it. `company` is a second player
  with late inputs. `hops` has the worst changes of system: one after another, in the middle
  of a resync, with the line cut; `doors` goes out to the title during one and right after it,
  and straight back in, with the same pilot and another. How it is made repeatable: `scripts/lib/driven.mjs`. `wander` finds
  its own way, so it plays any game (`DATA=<folder>`), for some minutes; its output then
  belongs outside the repository. `HIRES=1`: it hires an escort in each bar;
  `ALSO=plunder,fighters,mine`: it does that too, in a ship that `QUERY` names. `plunder`
  and `mine` have a plug-in of their own, written as they start (`scripts/lib/more_data.mjs`):
  the made-up data has no rock that holds something, no scoop and no cargo on a raider.
  `models` has 3D models as well (`scripts/lib/model_data.mjs`), and compares what each
  ship is drawn from, at the same tick on each engine: its place, its speed, its pose
  and its glow. `ENGINES='ts,rust!stale@velocity,rust!stale@disabled'` shows that it
  notices an old velocity or a forgotten disabled state, which no checkpoint does.
* Headless: `scripts/rust_party_browser.mjs`: three and four players in one room on mixed
  engines (`ROOMS='ts,ts,ts;rust!trap,both,ts'`, the first room to compare with), every
  checkpoint of each two compared and the times that each took the room anew.
  `CUTS=11` has the first's line go, in that round while it gives up.
  `scripts/rust_jumps_browser.mjs jump|gate` is the same for players who go to another system
  together with their fleets, on one tick and a few after it, where somebody is already.
* A page that the room convicts: `rust_engine/convicted_test.ts`, and headless
  `scripts/rust_convicted_browser.mjs` (an engine with a fault, and a sound one with one wrong state).
* `scripts/rust_visits_browser.mjs`: many systems of any game, each in another ship, with all
  weapons firing, and the refusals counted by reason. `scripts/rust_long_browser.mjs`: one
  long session, and every ten minutes what the engine, the worker, the page and the server
  hold in memory; `grows` names the lists that only get longer.
* `scripts/rust_faulty_engine.mjs` makes an engine with a fault that only a comparison
  finds; `FAULTY=<file>` gives it to the two scripts before and after this line.
* `scripts/rust_costs_browser.mjs`: load time, frames and the worker's time on each engine,
  also on a slowed page. `scripts/dock_reconnect_browser.mjs` and
  `scripts/entry_control_lag.mjs` take `ENGINE=rust|both`.
* Headless: `scripts/rust_switch_browser.mjs` (made-up data and pilots): the page
  without the switch, each way to the standard engine with its sentence, the way
  back at a tick of a seed (a core of TypeScript's that refuses in Rust's place),
  the report, a pilot's copy made and brought back, or saved as a file and imported.
* Headless: `scripts/rust_copies_other_build_browser.mjs`: a store with copies
  in it, opened, played and pruned by another build (main's) on the same origin.
* Headless: `scripts/rust_tables_browser.mjs` (made-up data, three servers of its
  own): the client's modules in a worker load the wasm and the tables; tables
  made in the browser are byte for byte the server's from the same files; a
  folder that changed between two loads gives its own tables, not the ones that
  the service worker still has.
