# Bring your own data, and the offline app (first pass)

Branch `feature/byo-data-pwa`. Matthew, 2026-12-01: "It'll be a lot easier to
host if I require people to bring their own files, and it simplifies asset
loading and allows saving the page as an offline PWA... I'd still want to keep
multiplayer for people with the same sets of nova files and plug-ins as each
other." And: plug-ins must be Windows `.rez` files or Nova data files (no
resource forks); Chrome's File System Access API first, Safari later.

The standing ruling still holds: plug-ins and Nova Files are swapped by moving
files around, like the original. No converters, no manifest to fill in. The
player picks a folder; editing that folder in Finder / Explorer is the whole
interface.

## What a player sees

* **Hybrid server (today's novajs.net).** Nothing changes: the server's data
  loads as before. The title has a small "Use your own EV Nova files…"
  button (Chrome/Edge). Picking a folder remembers it and reloads.
* **A remembered folder.** The next visit reads it again. Chrome keeps the
  folder handle in IndexedDB, but a page's permission to read it lapses when
  the last tab of the site closes, so the page asks once: "Continue with
  "EV Nova"". No click is needed while another tab of the site has it. The
  title then offers "Change EV Nova folder…" and, on a server with data,
  "Use the server's data" (forgets the folder). `?serverData` ignores the
  folder for one load.
* **A server without data** (`NOVA_BYO_ONLY=1`) or **no server at all** (the
  installed app, offline): the page asks for the folder before the title.
* **Firefox / Safari**: "Choosing your own EV Nova folder needs Chrome or
  Microsoft Edge", and the server's data when the server has some.

## Architecture

```
index.html -> boot_bundle.js (client/byo/boot.ts)
                |  registers the service worker (pwa/service_worker.ts)
                |  probes /serverInfo.json (has data? reachable?)
                |  mounts the folder: layout rule, file list, fingerprint
                |  starts the LOCAL DATA HOST (client/byo/local_data_host.ts)
                v
             browser_bundle.js (the game, unchanged above fetch)
                |  every game-data URL: /gameData/..., /preloadData.json,
                |  PICT/sprite PNGs, sounds, /title_music.mp3, /movies/...
                v
      service worker --cache hit--> Cache Storage novajs-data-<build>-<fingerprint>
                |  miss
                v  postMessage
      local data host (the page) --> parse worker (client/byo/data_worker_entry.ts)
                                       NovaParse over a BlobDataSource
                                       + GameDataAggregator + objects/ embedded
                                       answers with common/game_data_routes.ts
```

The game bundle does not know where its data comes from: it fetches the same
URLs, and the service worker answers them from the player's folder when the
page mounted one. PIXI's image loads, `@pixi/sound`, the title music's
`<audio>` and the simulation worker's fetches all go through the same path.
A dedicated worker's requests reach the service worker under the worker's own
client id, so the page starts the simulation worker with `?byoHost=<page id>`
(the service worker reads it off the worker's script URL).

### The parser on bytes (`novaparse/src/data_source.ts`)

`IDSpaceHandler` and `readNovaFile` no longer touch `fs` or `path`: they list
and read through a `NovaDataSource`.

* `NodeDataSource` — the server, tools and specs: data forks and (macOS)
  resource forks, `fs` imported lazily.
* `BlobDataSource` — a browser's picked folder: an in-memory tree of `File`s.
  **Data forks only.** A file the loader would read from its resource fork (a
  classic Mac plug-in: no `.rez`/`.ndat`/`.npif` extension, empty data fork)
  is skipped with `ResourceForkUnavailableError`: *"Nuke" has no data — it is
  a Mac resource-fork plug-in, which isn't supported here. Use the Windows
  .rez version of the plug-in.* The mount screen lists every such file.

Paths go through `posix_path.ts` (node's `path.posix`, spec'd against node).
`resource_fork`'s `readResourceFork` imports `fs`/`path` lazily; the few
`Buffer` uses are browser-safe. In the browser bundles `pngjs` is aliased to
its own browser build (esbuild.config.js).

**Identity (spec'd).** For the same data-fork files, the browser source and
the server's filesystem source give the same load: ids, override winners,
plug-in load order, Require/Contribute flag namespacing and control-bit
namespacing (`novaparse/test/data_source_test.ts`: the plug-in fixture, the
synthetic data set, and the real stock Nova Files — every ship, outfit,
weapon, system and government compared as JSON).

### The layout rule (`client/byo/folder_layout.ts`)

The player may pick:

1. **the game's folder** (it has a child named `Nova Files`, any case) —
   Nova Files from it, `Plug-ins` (any case) beside it if present;
2. **the Nova Files folder itself** (named so, or holding `.ndat` files) —
   Nova Files only. A web page cannot see a picked folder's parent, so no
   plug-ins load, and the player is told to pick the folder above it;
3. **the folder above the game's folder** (exactly one child holds `Nova
   Files`) — rule 1 on that child, with a note naming it.

Anything else is an error that says what to pick. Inside, the loader's own
rules apply unchanged: Nova Files' files; each Plug-ins file is a plug-in;
each Plug-ins folder is ONE plug-in made of the files directly inside it
(Matthew's folder extension). Files are listed under the canonical names
`Nova Files/...` and `Plug-ins/...` whatever the case on disk, so the
fingerprint does not depend on it.

### Caching

* **Per-file hash cache** (IndexedDB `novajs-byo/hashes`): SHA-256 keyed by
  (path, size, modification time). An unchanged folder computes its
  fingerprint without reading a byte (warm mount: ~1 ms for 22 files).
* **Response cache** (Cache Storage `novajs-data-<build>-<fingerprint>`):
  every game-data answer the local host gave, under its GET URL; the batch
  POST is split per id and answered from the same entries. Keyed by the BUILD
  too, because the conversion code changes between builds. A warm start
  answers the title and the first system entirely from it and starts the
  parse in the background five seconds later.
* **Why not "re-parse only the changed file".** The raw parse of every file
  is cheap — 0.15 s for the stock Nova Files and ~0.4 s with Matthew's
  plug-ins, in node and in the browser alike — while every converted answer
  (a ship, a sprite sheet) can depend on any file (overrides, namespacing,
  ships borrowing another ship's PICT). So a changed file invalidates the
  data set's response cache (a new fingerprint is a new cache), the parse
  reruns in well under a second, and conversions are redone lazily, as on
  the server. A per-file cache of raw resource maps would save a fraction of
  a second and risk serving stale cross-file results.

## The data fingerprint (`novaparse/src/data_fingerprint.ts`)

```
manifest    = every file the loader reads, IN LOAD ORDER (Nova Files, then
              each Plug-ins entry; a plug-in folder's files inside it), as
              [path relative to the data root, byte size, SHA-256 of the
              bytes the loader reads (data fork for .ndat/.npif/.rez,
              resource fork otherwise)]
fingerprint = first 32 hex digits of SHA-256(canonical JSON of the manifest)
```

`.mp3`/`.mov` are not game data and are left out, as the loader leaves them
out. A file the source cannot read (a Mac plug-in in a browser) is listed by
name with no hash. The plan walks the folders exactly as `IDSpaceHandler`
does, and `data_fingerprint_test.ts` pins the plan to the order the loader
really read. The server computes it at start (`game data fingerprint
631d6e82… (66 files, ~540 ms)` for Matthew's Nova_Data) and serves it at
`/gameData/dataFingerprint.json`; a mounted page serves its own at the same
URL. Same files ⇒ same fingerprint, from the server's disk or a browser.

## Multiplayer

Every system is still a room named by the system id, and a room now runs ONE
data set:

* a room the server **archives** (one of the server's own systems, on a
  server with data) is pinned to the server's files, even while empty;
* any other room is pinned to its **first joiner's** files and forgets them
  when it empties.

Before a system entry joins a room the client asks `/roomData/<room>.json`
(`client/room_keys.ts`). Not pinned, or pinned to its own files: it joins.
Pinned to other files: the player is told which files differ —

> Other players are in this system with different game files, so you are
> flying here without them.
> Only you have: Plug-ins/Starbridge Bay.rez

— and the entry joins `<system id>#<first 12 digits of its fingerprint>`
instead: the room of everyone with exactly its files. (On a hybrid server
whose files differ from the player's, the notice says so once per session.)

The relay enforces it (`rollback_relay.ts` data gate): `joinRequest` carries
the joiner's fingerprint and manifest (`DataDeclaration`, a schema-only
change under protocol 8); a joiner whose fingerprint differs from the room's
is refused (`joinRefused`, the reason listing the files) and kept out of the
room's votes, hashes and inputs. The refused client's simulation worker
detaches from the room and plays on alone (the rare race where two
different players enter an empty room in the same instant). A joiner that
declares nothing (the node tools, an older client) is taken to run the
server's files.

Rooms the server does not know are opened **on demand**, unarchived
(`server_plugin.ts`, capped at 4096): a BYO player's plug-in systems, the
`#fingerprint` rooms, and every room of a relay-only server.

### What the server reads from game data (audit)

| Server part | Needs game data today | With every peer bringing its own |
|---|---|---|
| `server.ts` start: the parse worker over `NOVA_DATA_PATH` | yes, exits on failure | `NOVA_BYO_ONLY=1` skips it |
| `/gameData/*`, `/preloadData.json` (setup_routes.ts) | yes | served by each page's local host; a relay-only server answers 404 |
| `/title_music.mp3`, `/movies/*` | raw files from Nova Files | served from the folder by the local host |
| `/settings/*`, `objects/` overlay | app files, not game data | settings stay on the server (and in the app shell cache); `objects/` is embedded in the parse worker |
| ServerPlugin: one room per system id, pre-created | yes (the system list) | rooms open on demand |
| RoomArchive (trailing sim: joiner baselines, the reference hash, fresh baselines for resync) | yes (`makeSystem` on the server's data) | none: joiners replay the room's log from genesis; hashes are compared among peers only (the 2-voter rule: trust the client) |
| Rollback relay itself (input log, tick clock, catch-up) | no — game-data refs on the wire are opaque to it | unchanged |
| Wire game-data refs + staging (`game_data_ref.ts`) | decoded by simulations only (clients, archive) | unchanged; each peer resolves refs against its own data, which the data gate makes identical |
| DesyncRecorder's `gameDataFingerprint` | the server's ids | "none (relay-only server)"; incidents still record the relay's side |
| `/version` build handshake, perf stats | no | unchanged |
| Room seed / room rules (genesis inputs) | no (server settings) | unchanged |

What a relay-only server gives up: archived baselines (a joiner of a
long-lived room replays the whole log; the log is not trimmed without an
archive — memory grows with a room's life), the archive's tie-breaking hash,
and fresh resync baselines.

## Offline and the installable app

* **Manifest** `/manifest.webmanifest` (fullscreen, black), icons
  `/icons/icon-192.png` and `icon-512.png` generated at build from
  `favicon.ico`'s 256 px image (`scripts/generate_pwa_icons.mjs`).
* **Service worker** `/service_worker.js`: precaches the app shell (index,
  the four bundles, settings, manifest, icons) under the BUILD STAMP at
  install. Online, shell files are fetched network-first (so a deploy is
  picked up exactly as before and the version handshake still decides);
  offline, they come from the cache. A new build is new service-worker bytes:
  it installs, takes over (`skipWaiting` + `clients.claim`) and drops the old
  build's shell and data caches.
* **No server**: the page runs the relay itself (`client/byo/local_relay.ts`):
  the same CommunicatorServer, MultiRoom and ServerPlugin as the game server
  (rooms on demand, no archive), wired to the page's CommunicatorClient by an
  in-memory channel that structured-clones each message on a macrotask. The
  game takes the exact code paths of online play with one peer. `?localRelay`
  forces it while online.

## Testing

* Specs: `novaparse/test/posix_path_test.ts`, `data_source_test.ts`,
  `data_fingerprint_test.ts`; `nova/src/client/byo/folder_layout_test.ts`,
  `client/room_keys_test.ts`, `communication/relay_data_gate_test.ts`,
  `common/game_data_routes_test.ts`.
* Headless: `scripts/byo_data_browser.mjs` (PORT = a server with data,
  BYO_PORT = a `NOVA_BYO_ONLY=1` server). A headless browser cannot drive the
  native picker, so `?byoTestHook` installs `window.novaByoTest`: the harness
  serves files from Nova_Data (read in place) and the page copies them into
  its origin-private file system and mounts THAT directory — a real
  `FileSystemDirectoryHandle`, remembered in IndexedDB like a picked folder,
  so the warm and offline reloads take the real path. Use
  chrome-headless-shell: full Chrome's new headless mode hung on screenshots
  of the game page.

## Measurements (2026-12-01, M-series Mac, chrome-headless-shell 150)

From `scripts/byo_data_browser.mjs` (lines starting `MEASURE`). "Cold" =
first mount of a folder in a fresh profile, measured from the moment the
folder is handed to the page (the test hook's one-time OPFS copy of the
files is not counted) to the title screen; "warm" = a reload with the same
folder, from navigation start to the title.

| | stock Nova Files | + Matthew's plug-ins |
|---|---|---|
| folder | 27 files, 154.9 MB | 71 files, 291.8 MB (Mac plug-ins as flattened .ndat) |
| cold: mount (scan + SHA-256 of every file) | 164 ms (141.7 MB hashed) | 323 ms (278.6 MB) |
| cold: parse worker (start + id space + preload) | 276 ms (parse 145, preload 32) | 455 ms (parse 290, preload 56) |
| cold: folder handed over -> title | 566 ms | 1206 ms |
| warm: navigation -> title | 244 ms (0 files read) | 214 ms (0 files read) |
| offline (devtools offline), navigation -> title | 185 ms | — |
| parse worker peak heap (JS + ArrayBuffers) | 167 MB | 320 MB |
| for comparison: server's data, first visit -> title | 838 ms | |

Whole-browser peak RSS (every Chrome process: renderers, GPU, service
worker) during a cold mount was ~1.5 GB against ~0.6 GB for a server-data
title load; it includes the test hook's copy of the files into OPFS, so
it overstates a real picked folder. The parse worker's heap is the honest
memory cost: about the folder's size plus ~15 MB, held while the page is
open (a warm start does not parse at all until a response is missing from
the cache).

## Known gaps

* **Mac resource-fork plug-ins** cannot be read by a browser at all; they are
  listed and skipped. Most of Matthew's plug-in set is in that format today.
* **Picking the Nova Files folder itself** loads no plug-ins (no parent
  access on the web).
* **The data response cache grows** with every data set and build tried; old
  builds' caches are dropped, other fingerprints of the current build are
  kept. No size cap yet.
* **Two tabs with different folders**: each tab hosts its own data and its
  workers name it, but a tab's plain fetch from a worker that does not name
  a host gets the server's data.
* **Race movies** play from the folder like the title music (raw file); not
  exercised by the harness.
* **Saves** are not tied to a data set: a pilot made with plug-ins and loaded
  without them meets missing ids exactly as it would on a server whose
  plug-ins changed.
* **The refused-join race** leaves that client flying alone in the system's
  room channel until its next jump (it re-checks then).
* **Relay-only rooms are not archived**, so a long-lived room's log grows and
  a late joiner replays all of it.

## Safari and Firefox

Neither has `showDirectoryPicker`. Both have `<input type="file"
webkitdirectory>`, which hands the page every file of a picked folder once
(no persistent handle), and both have the origin-private file system. The
plan: offer the input as the fallback picker, copy the picked files into
OPFS (a one-time copy of ~150-300 MB, with a progress bar), and mount the
OPFS copy exactly as the test hook does; the player re-picks after editing
the folder ("Update my files"). The service worker, cache, parse worker and
relay need no change. iOS Safari's storage eviction and the copy's size
are the open risks.
