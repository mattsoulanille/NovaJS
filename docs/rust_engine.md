# The Rust engine in the game

`rust/` holds a second engine for the simulation, compiled to wasm
(rust/README.md). This is what the game itself has for it so far; nothing
starts it yet, and nobody who plays without it loads or waits for any of this.

## What it is loaded with

Two JSON texts, in the format of `rust_engine/engine_json.ts` (`-0.0`, "Infinity",
Maps as pairs):

| | The tables | A room |
|---|---|---|
| Made by | `makeGameTables(gameData)` (`rust_engine/game_tables.ts`) | `makeRoom(world, {baseline})`, `roomText(dataId, room)` (`rust_engine/room_text.ts`) |
| Of | all of the game's data that the engine reads | one system: a world of `makeSystem` that has made **one step**, or a server's snapshot (`baseline`) with the world that has restored it |
| Named by | `dataId`, a hash of all the rest of the text | the `dataId` of its tables: the engine refuses a room of others |

`systemOrder` in the tables is the build's (`rust_engine/system_order.ts`): the
engine runs exactly the systems it was ported for, in that order, and refuses
the tables otherwise. A system that TypeScript has and Rust does without is
listed there with the reason.

A row that the data set lists and that does not load is left out, and named in
`missing`: TypeScript plays without it until something needs it, and so does
the engine. Rows that every room needs (gövts, sÿsts, ränks, jünk) fail the
whole.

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
since its name has its hash. `rust_engine/fetch_engine.ts` asks for both and compiles
the wasm while it arrives.

A wasm runs only with the build it was made for. The manifest says, and the
server and then the client compare with their own:

- `sources`: a hash of the Rust sources (`scripts/engine_sources.mjs`), which
  `npm run build` compiles into both. They lay out the memory that the client reads.
- `systems`: a hash of the system order. `build:rust` has the engine take tables with
  this order before it writes anything.

So after a change under `rust/crates`, or to the systems, both builds are to be
run again; until then the manifest says why there is no engine.

## What it cannot play

`whatRustCannotPlay(engine, tables)` (`rust_engine/unplayable.ts`) says in words
for the player why a game can't be played on it, or nothing. It asks the engine
and has no list of its own. `load_tables` itself refuses only what would leave
the tables unreadable; that a weapon ends in a fighter, or releases more than 8
kinds in a chain, it only notes, and refuses the first room that can hold one.
So the function loads the tables and then a room in which every shïp may
appear and every oütf be given. Run it before the first room, or on an instance
of its own: it leaves that room behind.
