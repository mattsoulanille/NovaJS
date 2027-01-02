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

## The byo flag

Matthew, 2026-12-12: everything on this page is OFF on the production server
(novajs.net) for now and ON for `npm run dev`, so dev could merge into main
without changing the public site. `ClientConfig.byo`
(`common/client_config.ts` `byoFor`), announced in the page like the wire
send policy and perf stats (`<meta name="nova-byo" content="on|off">`):

| Server environment | byo |
| --- | --- |
| `NOVA_BYO_ONLY=1` (no game data) | on, always |
| `NOVA_BYO=1` / `NOVA_BYO=0` | on / off, whatever NODE_ENV |
| `NODE_ENV=production` (`npm run start:prod`, docker/Dockerfile) | off |
| anything else (`npm run dev`, `npm start`) | on |

Off, the page is exactly main's before this work: index.html's inline loader
starts `browser_bundle.js` directly (no boot bundle, no `/serverInfo.json`
probe), so there is no service worker registration and no 5 s controller
wait, no title buttons, and a folder remembered in IndexedDB is ignored (not
forgotten). The server injects no manifest/icon/theme-color tags, so the
browser offers no install. The game bundle unregisters any service worker an
earlier flag-on build left on the origin (`client/byo/service_worker_cleanup.ts`;
the page doing it stays controlled until it unloads, its caches are left).
The data fingerprint, the relay's data gate and fingerprint rooms stay on
everywhere: every server-data player declares the server's fingerprint and
they all match.

A page with no config (an older server, a static host) takes the bundle's
own default, `byoFor({NODE_ENV})` of its build: on in a development bundle,
off in a production one. The installed app does not depend on it: its
offline page is the server's own page, cached by the service worker with the
server's meta in it.

## What a player sees (flag on)

* **Hybrid server.** The server's data loads as before. The title has a
  small "Use your own EV Nova files…" button (Chrome/Edge). Picking a folder
  remembers it and reloads.
* **A library of scenarios** (a folder of game folders): a picker lists the
  scenarios; each keeps its own pilots (see "Scenario libraries").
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

**Not every file is a plug-in** (`read_nova_file.ts` `readFileResources`,
`id_space_handler.ts` `NOT_DATA_EXTENSIONS`; Matthew's library: "EV
Haikus.gif" in EV Classic for Nova's Nova Files used to end on an error page
calling it a Mac plug-in). The same rule on the server and in the browser, in
Nova Files and in Plug-ins:

1. A name that is obviously not a plug-in is skipped by name, unread: a
   dotfile, or `.gif .png .jpg .jpeg .pict .pct .bmp .tif .tiff .icns .ico`,
   `.txt .rtf .rtfd .pdf .doc .docx .html .htm .md .log .csv`,
   `.zip .sit .sitx .hqx .bin .7z .dmg .gz .tgz .tar .rar`,
   `.mp3 .mov .mp4 .m4v .avi .wav .aif .aiff .mid .m4a`,
   `.ttf .otf .ttc .dfont`, `.app .exe .sh .command .url .webloc .nplay .plt`.
   Listed as "not game data (by its name)" in the load report and the
   console (info, not a warning). A folder inside Nova Files is skipped too.
2. `.rez` / `.ndat` / `.npif`: read from the data fork, as before.
3. Any other name: read from the data fork when its bytes are a resource
   file (a `.rez` header, or a resource-fork header whose offsets fit the
   file); from the resource fork ONLY when the data fork is EMPTY (a classic
   Mac plug-in, the one case that still says "use the Windows .rez
   version"); otherwise it is not a plug-in (`NotAPluginError`), skipped.

A per-file problem never fails the scenario: a plug-in that cannot be read
is listed and skipped; a non-data file in Nova Files is skipped like one in
Plug-ins. Only the core data itself failing (Nova Files' resource files
unparseable) fails the load. Plug-ins that load give the same load order and
the same fingerprint as before (the fingerprint planner and the browser's
digester apply the same rule; `novaparse/test/not_a_plugin_test.ts`, and
the server's fingerprint of Matthew's Nova_Data is unchanged at
`3a860e3d387f84ec56782ffef0a2c23f`).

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

### Scenario libraries: what the player may pick (`client/byo/scenario_library.ts`)

Matthew: "Players likely also have a large collection of scenarios they may
want to swap between... We can support mounting a parent directory of
scenarios and save pilot files and gameplay preferences per-scenario."

The player picks ONE game folder or a LIBRARY (a folder of scenarios); both
are read by the same rules, a single game being a library of one.

**The recommended layout** (Matthew, 2026-12-01; the "choose your folder"
panel shows it too):

```
EV Nova/                   <- pick this folder
├── Nova Files/            the base game
├── Plug-ins/              (optional) the base game's plug-ins
├── Pilots/                (optional) original pilot files
└── Scenarios/
    ├── Acheron/           Plug-ins/ (and Pilots/) on the base game
    └── EV Override/       its own Nova Files/ (a total conversion)
```

The root is listed as the scenario **"EV Nova"** (the base game with its own
Plug-ins), and its Nova Files is the base for every plug-in-only scenario;
each folder in `Scenarios/` is a scenario. The older layouts keep working: a
flat folder of scenario folders, one game folder, the Nova Files folder
alone.

**What is a scenario.** A folder holding any of: a `Nova Files` folder (any
case), a plug-ins folder (below), or a `.nplay` file. Its id is the name of
the folder holding its Nova Files / Plug-ins / Pilots (Matthew's ruling),
except that a library's root is "EV Nova". The picked folder P:

* P itself is a scenario when it has one of those; it is listed first (as
  "EV Nova" in a library, under its own name when picked alone), and its
  Nova Files is the library's **base** for the plug-in-only scenarios;
* every folder in P's `Scenarios/` (any case) that is a scenario is one, and
  so is every child folder of P that is a scenario (one level: deeper
  libraries are not searched);
* P is the Nova Files folder itself (named so, or holding `.ndat` files,
  with no scenario inside): one scenario, Nova Files only — a web page cannot
  see a picked folder's parent, so no plug-ins load, and the player is told
  to pick the folder above for them;
* no scenario at all: an error saying what to pick.

With more than one scenario a picker lists them (name, plug-in count, own
or base Nova Files, `.nplay`); the choice is remembered per browser
(`novajs:byo:scenario`), and the title offers "Scenario: X — change…"
(`?chooseScenario` asks again for one load).

**Inside a scenario.**

| Folder or file | Rule |
|---|---|
| `Nova Files` (any case) | its own, when the browser can list it AND it holds a data file — and then ONLY its own: a total conversion loads no stock Nova Files underneath (Matthew: "If there's a Nova Files folder, omit the original nova files"); a symlink (`Extra Outfits/Nova Files -> ../../Nova Files`) counts if the browser follows it |
| a `Nova Files` with no data file (empty, or only what the not-a-plug-in rule skips: `.DS_Store`, readmes, pictures) | the same as none: the base below. Polycon ships an empty one (a `.DS_Store`) beside plug-ins made for the stock game (its readme: install into Nova Plug-ins); read as its own, it was a "total conversion" with no data and Enter Ship failed (Matthew, 2026-12-02). Its Plug-ins load as everywhere else (each file a plug-in, each folder one) |
| `<name>.app/Contents/Resources/Nova Files` | when there is no usable `Nova Files` beside it, a Nova Files inside an app bundle of the scenario is its own (Ashen Galaxy and Acheron ship so; the bundle named after the scenario first, then by name, so not "Ashen Galaxy CHEAT.app"). Only `Contents/`, `Contents/Resources/` and that folder are listed: never `Contents/MacOS` or the executable |
| no listable Nova Files | the library's base (P's own); else the base Nova Files the player picked ONCE ("Where is the base game?", remembered in IndexedDB for every scenario that needs it) |
| `Plug-ins`, `Plug-Ins` (any case), `Nova Plug-ins` | the plug-ins folder: the first that exists, in that order (the EVN Bible calls it the "Nova Plug-Ins" folder); another one present is skipped (logged) |
| `Plug-ins-mac`, `mac_plugins`, `Mac Plug-ins` | Mac resource-fork copies: skipped silently when a plug-ins folder exists; when it is the only one, it is read, so its plug-ins are listed as unreadable with the .rez advice (Matthew: "this probably has resource fork stuff in it") |
| loose `.rez`/`.ndat`/`.npif` at the scenario's top level (`White Dwarf Cheats.rez`) | skipped (logged to the console, not shown: Matthew, "Skip them"; the original loads only Nova Files and Plug-ins) |
| `.nplay` | marks a scenario but is not required; its contents are ignored (Matthew's sample is one byte: "It might just be for one of the various 'get nova to run on mac again' apps") |
| `Pilots/` | the original's pilot files: Open Pilot lists them under the scenario's pilots, each with an Import button that runs the original-pilot importer into THIS scenario's pilot list. The files are only read, never written. A Mac pilot (its data in the resource fork; an empty data fork here) is listed as unreadable |
| archives, `.app` bundles (but for the Nova Files above), documents, tmp folders, `pilotlog.txt` | ignored |

Inside the chosen folders, the loader's own rules apply unchanged: Nova
Files' files; each Plug-ins file is a plug-in; each Plug-ins folder is ONE
plug-in made of the files directly inside it (Matthew's folder extension).
**A multi-file pack goes in its own folder in Plug-ins**, so its files share
one id and Require/Contribute-bit namespace: Polycon's 12 files refer to
each other's NEW ids (a shän in "Polycon Ships 2" draws rlëD 1085 of
"Polycon Ships 3") and share control bits, so loaded as 12 separate
plug-ins the parse fails ("Ship nova:153 is not defined"); in
`Plug-ins/Polycon/` they load. A deliberate difference from the original
(Matthew's ruling on #389, 2026-12-02). When a scenario fails on an id no
data source defines and its Plug-ins holds several loose data files, the
picker's error adds that advice (`packFolderHint`, scenario_library.ts).
Files are listed under the canonical names `Nova Files/...` and
`Plug-ins/...` whatever the folders are called, so the fingerprint does not
depend on it.

**Data sets without the stock Nova Files.** NovaJS had one assumption about
stock data that a total conversion breaks: an animation whose rlëD the data
set lacks is parsed with the placeholder sprite sheet `default`, which no
data source defines, so entering White Dwarf (four such weapons, one on the
starting ship) failed with "SpriteSheet default is not defined by any data
source". The aggregator now serves the built-in default sheet for that
literal id of the three sprite-sheet types (any other missing id still
rejects). White Dwarf, loaded alone, now flies (harness `library` phase). A
second fix found on the way (on main now): `.rez` entry indices count from
the header's firstIndex, which White Dwarf's title files do not start at 1.

**A scenario that fails is never a dead end** (`client/byo/boot.ts`
`mountWithUi`; Matthew: "I need a way to swap scenarios if this happens").
Whatever goes wrong mounting or parsing a scenario, the page goes back to the
scenario picker with the error above the list ("\"X\" could not be loaded:
… Choose another scenario, or another folder."), and the picker offers
"Change folder…" and, on a server with data, "Use the server's data". The
failed scenario stays remembered, so a reload lands on the same picker with
the error again rather than looping. The picker shows these two buttons
whenever it is shown at page load, not only after an error. If even the
folder scan fails, the page asks for another folder; a failure outside the
mount offers "Choose another folder…" and "Use the server's data".

**Title art a total conversion lacks.** EV Classic for Nova and EV Override
for Nova bring only PICTs 8000, 8030 and 8100 of the title: a missing logo
(PICT 8010), emblem (rlëD 8020), slide strip or button sheet is now left
blank (a console warning) instead of the title never building. And their
rlëDs end some frames before the last line (asteroid 128: 35 of 48 lines),
which the decoder refused, so no ship or asteroid loaded and entering space
failed; the missing rows are now left clear (`rled_resource.ts`, spec'd).
With both, EV Classic for Nova flies (harness `real` phase).

**Ashen Galaxy and Acheron** (their Nova Files converted to .rez, 2026-12-02)
load alone and fly. Ashen Galaxy brought three things NovaJS did not read:
version 1 PICTs (its 1-bit rollover and cursor masks, PICT 8021 and 8081),
a QuickTime "Animation" (`'rle '`, 16-bit) image in a PICT (its title
slide strips, PICT 8030-8032), and a cursor that is a PICT pair rather than
rlëD 8080 (spïn 650; Acheron's too). All three are read now
(`pict_parse.ts`, `qt_animation_decode.ts`; the cursor is
`TitleScreenData.cursor`). Acheron lacks snd 380/381 (cloak) and 600-603
(title clicks and roll-in), which it does not define: those play nothing.

**Game data that is all Mac resource-fork files** (Ashen Galaxy's and
Acheron's Nova Files in their apps: `AG Graphics 1` and the rest have empty
data forks) cannot load in a browser at all. (Acheron used to "load" as the
stock game plus its Renegade Enhance plug-in, because its app was ignored;
it is a total conversion, and now says so.) The mount says so before parsing: *The game data of "Ashen
Galaxy" is in Mac resource-fork files (12, such as "AG Graphics 1"), which a
browser cannot read. Convert them to Windows .rez files (for example with
plugconvert -rez) and put those in the scenario's Nova Files.* — shown at the
scenario picker like any failure.

**Art the space view asks for that a data set lacks** (`display/`). A data
set without the stars' rlëD 700 (Polycon's plug-ins loaded without the stock
Nova Files) failed Enter Ship: "Failed to enter game: ... SpriteSheetFrames/
nova:700.json ... SyntaxError: Unexpected token 'N', "No SpriteS"... is not
valid JSON". Now:

* no rlëD 700: no starfield (one console warning per page), the world builds;
* the game cursor's rlëD, the target corners' cicns and the status bar's
  backdrop PICT: missing means not drawn, with a warning, never a rejected
  build or an unhandled rejection;
* `display_asset_data.ts`: a display asset the data source answers 404 for
  rejects with `MissingAssetError` ("SpriteSheetFrames nova:700 is missing in
  this data set") instead of PIXI's JSON parse of the 404 text. Only the
  failure path changed (it asks the URL again to learn the status); a load
  that works is the same as before.

Still required: the status bar's ïntf 128 (a data set without one has no
status bar to build; the stock files and every total conversion seen have it).

**Symlinks.** Whether Chrome's File System Access API lists a symlinked
folder (and follows it) could not be checked headlessly (the test hook
mounts an origin-private copy, which has no links). The rule covers both
outcomes: a link the browser lists and can open is used; one it lists but
cannot open, or does not list, falls back to the base.

**Per-scenario pilots** (`title/pilot_registry.ts`). The scenario id is the
scenario's FOLDER NAME, not its fingerprint: adding a plug-in changes the
fingerprint, and the player's pilots should stay with the scenario, as the
original's Pilots folder does. (Two libraries with a same-named scenario
share its pilots; renaming the folder starts a fresh list — the old pilots
come back with the old name.) What is scoped is the pilot REGISTRY:

* the server's data (and every pilot made before scenarios) keeps
  `novajs:pilots` and the legacy single slot exactly as before;
* scenario `<id>` has `novajs:pilots:scenario:<id>`; its new pilots' ids
  carry a tag of the scenario, so two registries never mint the same id;
* pilot saves stay `novajs:save:pilot-<id>`, so no pilot data moves and the
  pilot store's migration rules apply unchanged; a pilot belongs to the
  scenario whose registry lists it, and one scenario cannot select
  another's pilot;
* a scenario never adopts the legacy slot, and with no pilot loaded it flies
  a slot of its own (`novajs:save:pilot-scenario-<id>`);
* per-pilot preferences (controls, the NovaJS Enhancements) live on the
  pilot record, so they are per scenario; the browser-level display
  preferences (scales, star density, debug buttons) stay global.

`title/pilot_scenario_test.ts` pins it: a pre-scenario player's registry and
legacy slot are untouched byte for byte, two scenarios keep separate pilots
and settings, and switching shows each its own.

### Caching

* **Per-file digest cache** (IndexedDB `novajs-byo/hashes`): each file's
  resource digests (see the fingerprint) keyed by (path, size, modification
  time). An unchanged folder computes its fingerprint without reading a
  byte (warm mount: ~1 ms for 22 files).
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

### Load time of a huge scenario (2026-12-02)

Matthew: "SuperNova Graphics takes kind of a long time to load due to how
huge it is." Its 45 `.rez` plug-ins (458 MB, on the 155 MB base Nova Files)
replace the ships with high-resolution sprites: 700 sheets, 5.5 GB of
pixels decoded, the largest 96 MB (Manticore 14102, 648 frames of
192x192). Measured with the harness's `big` phase (below), the time went
to **entering space on a cold load**, not to the title: the parse worker
converted each ship's sprite sheets (decode, pack, PNG, a hull per frame)
one after another, 19 s, with a 3.5 GB heap. What changed:

* **The PNG writer** (`novaparse/src/png_encode.ts`). pngjs tried all five
  row filters per row and deflated at level 9 in JavaScript: ~15 of those
  19 s. Now filter 0 and the platform's zlib through CompressionStream
  (browsers and node 18+). Sprite PNGs come out smaller (Manticore 3.85 MB,
  was 4.52), title PICTs the same size; the DECODED PIXELS are exactly the
  same (the stock identity digest of decoded pixels and hulls is
  unchanged), only the compressed bytes differ, on the server too. rlëD
  frames decode into plain RGBA arrays instead of pngjs objects (whose
  constructor built a stream parser and a deflater per frame).
* **A pool of sheet workers** (`client/byo/sheet_pool.ts`). NovaParse takes
  a `spriteSheetConverter` (NovaParseOptions); the parse worker hands each
  sheet's pixel work, as the rlëD's bytes, to up to four workers running its
  own bundle with `?sheets` (hardware threads minus two), started on the
  first sheet, one job each; a failed worker's job is done in the parse
  worker. The hulls are simulation state and are the same on any thread
  (`novaparse/test/sprite_sheet_job_test.ts`). Only the browser uses it;
  the server converts in its parse worker as before.
* **Hulls, frame tables and PNGs are separate jobs** (#399,
  `novaparse/src/parsers/sprite_sheet_views.ts`). A sheet's hull read (the
  simulation's staging, the server's per-system resource lists) used to
  pack and encode its PNG too. Now each view is made on request; requests
  that meet before the work starts share one decode, and a job says what
  it wants (`SpriteSheetJob.want`), so the sim's hull job and the
  display's image job can run on two sheet workers at once. Decoded pixels
  are never kept past the job (a later request decodes again: 0.14 s for
  every stock sheet, against 640 MB of RGBA if kept).
* **PICT PackBits** appended each repeat run with `concat`, copying the
  scan line so far every time: quadratic, ~0.8 s of planet pictures.
* **A cold mount parses while it fingerprints** (`mount.ts`
  listScenario / fingerprintScenario). A file missing from the digest cache
  means the load is cold and will parse anyway, so the parse worker starts
  right after listing; the fingerprint reads and digests four files at once
  and combines them in load order (same value, `mount_test.ts`). The cache
  rules are unchanged: an unchanged folder reads nothing, a changed size or
  modification time re-reads that file only.
* **Images leave the parse worker as copies.** It used to transfer the
  parser's cached image buffer, detaching it, so any second answer of that
  image from the parse worker would have been empty or failed to clone (a
  latent defect: the harness's two simultaneous fetches of one image did
  not trip it on dev either). The worker now keeps the PNGs it made, as the
  server does.

What was NOT the problem: the files are read with `Blob.arrayBuffer()` per
file and never held twice (the mount's copy is dropped after hashing; the
parse worker keeps one copy, ~the folder's size, because resources are
views into the file buffers), and a warm load reads nothing. Reading
resource bytes lazily with `File.slice` would cut the parse worker's
~0.6 GB baseline, but every resource parser reads its DataView
synchronously, so it is a larger change than this needed.

Every converted answer is still cached per build: after a rebuild (Matthew
on dev) the first load of each system is cold again.

Measured (`PHASES=big`, M-series Mac, chrome-headless-shell 150, the base
Nova Files + SuperNova Graphics: 121 files, 618 MB, 68 of them data files
of 602 MB; dev 8b946166 against this work on top of it):

| | before | after |
|---|---|---|
| cold: scenario pick -> title | 1595 ms | 1031 ms |
| of which fingerprint (read + SHA-256 of 602 MB) | 694 ms | 541 ms |
| of which parse worker (id space + preload) | 514 ms after the fingerprint | 644 ms, alongside it |
| cold: Enter Ship (new pilot, `?nointro`) -> in space | 17.9 s | 4.3-5.0 s |
| parse worker peak heap, cold Enter Ship | 3.35 GB | 0.81 GB |
| whole browser peak RSS, cold Enter Ship | 5.1 GB | 3.6 GB |
| warm reload: navigation -> title (0 files read) | 255-278 ms | 244-255 ms |
| warm reload: Enter Ship -> in space | 0.68-0.70 s | 0.72-0.75 s |

The warm numbers were already good (everything from the response cache);
the parse worker's ~0.6 GB on a warm load is the files it holds once its
background parse has run.

## The data fingerprint (`novaparse/src/data_fingerprint.ts`)

The fingerprint digests what the loader LOADS, not the files it loads it
from, so a Mac resource-fork plug-in, its `.ndat` copy and its `.rez` copy
(and a top-level `Nuke` beside a converted `Nuke/Nuke.rez`) match:

```
for each plug-in, in load order (the Nova Files first, as the plug-in
"nova"; then each Plug-ins entry, a folder's files inside it):
    prefix    = its namespace as the loader resolves it (pluginPrefixFor)
    resources = every (type, id, name, SHA-256 of the data) of the types the
                loader reads, the plug-in's files merged in load order (a
                later file's copy of an id replaces the earlier one, as in
                the id space), sorted by type then id
    digest    = SHA-256 of [prefix, resources]
fingerprint = first 32 hex digits of SHA-256 over the [prefix, digest]
              pairs in load order
```

**Why that is the load.** A plug-in's files load one after another, so the
loaded id space is a fold, over the plug-ins in order, of each plug-in's
merged resources (an id overrides the stock one when that exists, else it
lives under the plug-in's prefix), and the flag / control-bit namespacing is
a function of that id space and the prefix order. Equal [prefix, resources]
sequences therefore load equal data.

**Where a file sits.** It matters exactly when it changes the prefix or the
load order, and not otherwise: `Nuke` and `Nuke/Nuke.rez` both load as
"Nuke" at the same position (match); `X.rez` beside `X b.ndat` loads after
it ("." sorts after " ") while a folder `X` loads before it — the same
plug-ins in another order, a different fingerprint (spec'd).

Left out: resource types the loader does not read; a plug-in that loads
nothing (an empty file, a Mac plug-in in a browser, an unreadable entry);
resource attributes (the loader keeps none); `.mp3`/`.mov`.

**What travels.** The fingerprint plus, per plug-in, its prefix, resource
count and digest, and the same per resource type (`DataDeclaration`, a few
KB): enough for the relay to say "Nuke: its wëap resources differ". The
per-resource lists stay with their owners: the server serves its own at
`/serverDataContents/<prefix>.json`, so a client whose copy differs from a
server-pinned room names the resources ("arpia: 3 resources differ (shïp
415, …)"); a room pinned by another player gets the type-level account.

**Cost.** The server reads every file's resource map and digests each
resource (Matthew's Nova_Data: 27 plug-ins including Nova Files, 14,919
resources), started alongside its parse: 640–740 ms at start (the per-file
byte hash it replaces took ~540 ms). Served at
`/gameData/dataFingerprint.json`; a mounted page serves its own at the same
URL.

**The Rust engine's tables** (`/gameData/engineTables.json`, docs/rust_engine.md)
are answered from the player's files too: the parse worker makes them with the
function that the server uses (`rust_engine/game_tables.ts`), when a page first
asks. The service worker keeps the answer in the cache that the build and the
fingerprint name, like every other route's, so neither another build nor
another folder is ever given them. Rows that had to be left out are named in the
page's console, as the server names its own in its log.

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
> Only you have: Starbridge Bay

— and the entry joins `<system id>#<first 12 digits of its fingerprint>`
instead: the room of everyone with exactly its files. (On a hybrid server
whose files differ from the player's, the notice says so once per session.)

The relay enforces it (`rollback_relay.ts` data gate): `joinRequest` carries
the joiner's fingerprint and per-plug-in summary (`DataDeclaration`, a
schema-only change under protocol 8); a joiner whose fingerprint differs from
the room's is refused (`joinRefused`, the reason naming the plug-ins and
resource types) and kept out of the
room's votes, hashes and inputs. The refused client's simulation worker
detaches from the room, forgets its clock and plays on alone until its next
jump (after a dropped line under the page's new id, which its ships are given
where they are), and the player is told so (the rare race where two
different players enter an empty room in the same instant, or a page that
could not ask `/roomData`). One refused when it comes BACK to a room (the
server started again with other files) has no world to play on in: it saves
and shows the lost-sync dialog at once, saying that the server's files or
version are others now, and its Reload button brings a page
with the right files or the right room. A joiner that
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

* **Manifest** `/manifest.webmanifest` (fullscreen, black; linked only when
  the byo flag is on, see "The byo flag"), icons
  `/icons/icon-192.png` and `icon-512.png` generated at build from
  `favicon.ico`'s 256 px image (`scripts/generate_pwa_icons.mjs`).
* **Service worker** `/service_worker.js`: precaches the app shell (index,
  the four bundles, settings, manifest, icons) under the BUILD STAMP at
  install. Online, shell files are fetched network-first (so a deploy is
  picked up exactly as before and the version handshake still decides);
  offline, they come from the cache. A new build is new service-worker bytes:
  it installs, takes over (`skipWaiting` + `clients.claim`) and drops the old
  build's shell and data caches.
  One answer is kept per path, whatever the query, and is given without the
  URL it came from (`pwa/kept_answer.ts`): the parse worker and the sheet
  workers are one file, and tell by their own location which they are.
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
  `common/game_data_routes_test.ts`. The flag: `common/client_config_test.ts`
  (every env combination, the meta round trip, index.html's loader),
  `client/byo/boot_test.ts` (boot on a fake page: off skips the service
  worker, the folder and the buttons), `client/byo/service_worker_cleanup_test.ts`.
* The harness below needs flag-on servers: any server not started with
  `NODE_ENV=production` (or one with `NOVA_BYO=1`).
* Headless: `scripts/byo_data_browser.mjs` (PORT = a server with data,
  BYO_PORT = a `NOVA_BYO_ONLY=1` server). A headless browser cannot drive the
  native picker, so `?byoTestHook` installs `window.novaByoTest`: the harness
  serves files from Nova_Data (read in place) and the page copies them into
  its origin-private file system and mounts THAT directory — a real
  `FileSystemDirectoryHandle`, remembered in IndexedDB like a picked folder,
  so the warm and offline reloads take the real path. Use
  chrome-headless-shell: full Chrome's new headless mode hung on screenshots
  of the game page.
* `PHASES=real` mounts Matthew's real library (`REAL_LIBRARY`, default
  `~/Projects/NovaJS/tmp/evn_test`, read in place; `REAL_SCENARIOS` picks
  which of its Scenarios/ to copy, with everything that sits in them except
  symlinks and `.app` bundles) plus a "Broken Scenario" whose Nova Files is
  a corrupt `.rez`. It checks EV Classic for Nova loads with "EV Haikus.gif"
  skipped and flies, that the broken one returns to the picker with the
  error and the escape buttons (also on a reload with it remembered), and
  that the other scenarios and "Use the server's data" work from there.
  Also: Polycon as it is on disk (an empty Nova Files; its 12 files in
  `Plug-ins/Polycon/`, one plug-in) flies on the base; "Polycon (moved)"
  (those files copied into a Nova Files, as Matthew tried) enters space
  without the stock art; "Polycon (loose)" (those files directly in
  Plug-ins: 12 plug-ins) fails with the one-folder advice at the picker;
  Ashen Galaxy and Acheron (their Nova Files, .rez,
  found in their app bundles: only `Contents/Resources/Nova Files` is
  copied) load alone with their plug-ins (Acheron's Renegade Enhance) and a
  new pilot flies; a synthetic "Mac Conversion" (empty data forks in its
  app's Nova Files) is named as Mac files at the picker. The `library`
  phase has a plug-in pack with an empty Nova Files (a `.DS_Store` and a
  readme) that loads on the base and flies.
* `PHASES=big` times a huge scenario (`BIG_SCENARIO`, default "SuperNova
  Graphics", from `REAL_LIBRARY` on its base Nova Files): scenario pick ->
  title and Enter Ship -> in space, cold and on two warm reloads, with peak
  RSS and the parse worker's heap; checks one fingerprint throughout, no
  file read when warm, and one image fetched twice at once.
  `BIG_PROFILE=1` saves a CPU profile of the parse worker during the cold
  Enter Ship. Specs of the load-time work: `novaparse/test/
  png_encode_test.ts`, `sprite_sheet_job_test.ts`, `resource_parsers/
  pict_parse_test.ts` (packBitsDecode); `client/byo/sheet_pool_test.ts`,
  `mount_test.ts`.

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

## Future: code rooms and a pure relay (sketch)

Matthew (2026-12-01): "I'm kind of imagining a situation where it lets
people join rooms by code, and if someone tries to join with different
plug-ins, they get booted. The server doesn't have to simulate the world and
just passes messages for clients. This also opens up the possibility of
WebRTC as an even later change." A sketch, with its open questions; nothing
of it is built.

**Rooms by code: a session layer.** Instead of one public room per system,
a player opens a room and shares its code; others join by it. A room spans
systems, so it needs another layer (Matthew: "we'll need another layer of
it") above today's per-system rollback rooms:

```
session  <code>             members, the session's data fingerprint, its
                            rules; join / leave / boot; who is in which system
  system rooms <code>/<system id>   today's rollback rooms (input log, tick
                            clock, catch-up), one per system a member is in
```

The session is a plain relay object: a member list and the opaque
fingerprint and rules strings, no simulation. A member entering a system
joins `<code>/<system id>`, opened on demand (as BYO rooms are today); a
member alone in a system is a one-peer system room. Today's per-system
public rooms become the special case "the public session". Open: a lobby
of open codes; whether a session outlives its last member.

**Booted on mismatch.** The content fingerprint above is what members
compare: the session holds its creator's fingerprint as an opaque string
and refuses (boots) a joiner whose fingerprint differs, handing it the
creator's per-plug-in summary so the joiner's client can say which plug-ins
and resource types differ. The relay never needs game data.

**Joining mid-game without an archive (proposed design).** Matthew:
"Perhaps they choose someone random in the system and ask for the state."
The joiner (through the relay) asks one random member of the system room
for a wire snapshot at a checkpoint tick, and asks one or two OTHER members
for their state hash at that tick (the desync checks already compute and
compare exactly these hashes). Snapshot hash agrees with the others: the
joiner restores it and replays the input-log tail from that tick, as it
does over an archive baseline today. Disagreement: ask another member (and
the disagreeing peer is a desync suspect, handled as today). Cost: one
full snapshot transfer plus a few hashes, against today's server archive
(a trailing simulation of every occupied room on the server). Alternatives:
replaying the whole log from genesis (works today on relay-only rooms; cost
grows with the room's age), or the server archive (needs game data). Needs:
a snapshot-request / snapshot-reply message pair relayed to one member, a
hash-request to others, and a rule for a lone member (nobody to vouch: take
its snapshot, there is nobody to desync against).

**Room rules.** Matthew: "Maybe the room creator, which is whoever opened
the room key first during this gameplay session." The first member to open
the code in the current session sets the session's rules; they travel in
each system room's first record (as `roomRules` does now), so every member
applies the same rules at the same tick. Open: changing them mid-session.

**WebRTC.** The relay becomes signalling only (the code lookup, SDP and ICE
exchange); members connect by data channels. Mesh: each member sends its
input records to every other (N−1 uploads each; fine for the handful of
players a room has). Host peer: one member plays the relay's part (tick
clock, input log, catch-up) — the relay code already runs in a page
(`client/byo/local_relay.ts`), so a host is that, with data channels as its
"sockets"; simpler ordering, but the host leaving needs a hand-over. The
rollback exchange wants an ordered, reliable channel for input records and
the clock (a stalled record forces a rollback anyway, so reliability beats
latency), and could use an unordered, unreliable one for state hashes and
speed votes. TURN is needed for peers behind symmetric NAT: either the relay
server also runs TURN, or such players fall back to today's WebSocket relay
(which keeps working unchanged). Open: mesh or host first; TURN costs.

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
