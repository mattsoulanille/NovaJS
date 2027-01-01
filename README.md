NovaJS
======

This is an experiment in making Escape Velocity Nova run in the browser. Escape Velocity Nova (EV Nova) is a game created by [Ambrosia Software](http://www.ambrosiasw.com/) in collaboration with [ATMOS](https://en.wikipedia.org/wiki/ATMOS_Software).

[Here's a live demo of the main branch](https://novajs.net) (supports multiplayer, works in modern browsers). There's also a [demo of the alpha js release](http://54.173.49.38/), which is an earlier version written in JavaScript ([0.1-alpha-js](https://github.com/mattsoulanille/NovaJS/releases/tag/v0.1-alpha-js)).

#### Controls (mostly standard EV Nova):
* Arrow keys to move
* Spacebar to fire
* **There is a button on the right side of the screen to add enemy ships.**
* L while moving slowly over a planet to land
* Tab to select a target
* W to choose a secondary weapon
* **Left Shift to fire secondary weapon** (not only Ctrl since that's used by Windows)
* R to choose nearest target
* Hold A to point towards target.
* M to open the map and select a system to jump to.
* J to jump.
* **Scroll down in the outfitter and shipyard with the arrow keys to see more items**

### Project Goals
* Function as a Nova Engine that can, given Nova files, run EV Nova.
* Support Nova Plug-ins.
* Improve on some of the issues with EV Nova's engine (such as limited turning angles) as long as doing so does not negatively affect gameplay.
* **Support multiplayer to an extent.**

## Wait, but isn't EV Nova Copyrighted?

Yes. Escape Velocity Nova is copyrighted by Ambrosia Software. I claim no rights to anything in the [objects](./packages/nova/objects) directory. The end goal of this project is to write a Nova engine that can interpret Nova files without including any Nova data itself.
## Getting Started

### Prerequisites

* [node.js](https://nodejs.org/) 22 or newer (what `engines` declares and what the Docker image and CI run), with the npm it ships.
* A Mac copy of EV Nova ([mirror](https://www.reddit.com/r/evnova/comments/cwwjnf/ambrosia_software_mediafire_archive_mirror/), [direct link](http://www.tuxedojack.com/hosted/ambrosia-archive/mac/Action-Adventure/EVNova%201.1.1.dmg)). The repo contains no game data.

### Building

The project is an npm-workspaces monorepo built with [turborepo](https://turbo.build/); the `turbo` binary is a devDependency, so nothing needs installing globally.

```
git clone https://github.com/mattsoulanille/NovaJS.git
cd NovaJS
npm ci          # never `npm install`: the lockfile is the build
npm run build   # turbo run build — every package, in dependency order
```

The second engine, in Rust, is optional and built apart: [docs/rust_engine.md](docs/rust_engine.md).

### Game data

Put (or symlink) your `Nova Files` and `Plug-ins` directories in `packages/nova/Nova_Data/`, so that `packages/nova/Nova_Data/Nova Files/Nova Data 1.ndat` exists. Files must be `.ndat` or Mac resource-fork format; Windows `.res` is not supported. On macOS a symlink is better than a copy, because the resource forks live in extended attributes that some copies drop. `NOVA_DATA_PATH=/some/dir` overrides the location.

A plug-in can also hold 3D models that are drawn in place of sprites, in a `models` folder inside its own (see [docs/model_assets.md](docs/model_assets.md)).

For a git worktree, `scripts/setup_worktree.sh [<commit>]` does the linking, `npm ci` and the build in one go (set `NOVA_DATA_CANONICAL` to where your data lives).

### Running

```
npm start                  # serves on port 8000 (settings/server.json)
PORT=8080 npm start        # the PORT env var overrides it
npm run dev                # rebuild and restart on change (turbo watch)
npm run start:prod         # the same server in PRODUCTION mode (below)
```

Then open [localhost:8000](http://localhost:8000).

#### Development vs. production mode

The one switch is `NODE_ENV`: `npm run start:prod` is `NODE_ENV=production node dist/server.js` (also what the Docker image runs); everything else — `npm start`, `npm run dev`, a bare `node dist/server.js`, the specs — is development. What it changes today is what a sender does with an outgoing wire message the Avro schema cannot carry (`packages/nova/src/communication/wire_send_policy.ts`). Such a message is a bug in the sender, so in development it is a **hard error**: the send throws. In production it is dropped with a warning and the socket is kept.

The policy has to hold on BOTH ends of a socket, and the browser bundle's own `NODE_ENV` is fixed when esbuild builds it — so the client does not use it for this. Instead the server injects the policy it runs under into the `index.html` it serves (a `<meta name="nova-wire-send-policy">` tag; `packages/nova/src/common/client_config.ts`) and the bundle reads it before opening its socket. One command therefore switches both ends without a rebuild; a page loaded from a development server keeps the strict policy until it is reloaded from the production one. The bundle's `NODE_ENV` still governs the bundle-only debug switches (`packages/nova/src/debug_flags.ts`).

### Testing

```
npm test                   # turbo run test — every package
```

Turbo always runs the `nova` and `novaparse` test tasks because they read gitignored game data and plug-ins. Installing or replacing that data leaves Turbo's source hashes unchanged. Builds and the other packages' tests still use the cache.

Specs that read the real game data mark themselves *pending* when `packages/nova/Nova_Data/Nova Files` is absent, so the suite is green (with several hundred pending specs) on a checkout without data; install it to run them. A `beforeAll` that loads the real data must start with `if (!novaDataInstalled()) return;` (a `pending()` thrown from a `beforeAll` is a suite failure, not a skip); the data gate (`packages/nova/src/test_support/nova_data_gate.ts`) fails an unguarded one even on a checkout that has the data, so the mistake shows up before CI. To run one package with a fixed spec order: `cd packages/nova && npx jasmine --config=jasmine.json --seed=22715`.

Every package's `build` first runs nova's `scripts/clean_stale_dist.mjs` against its own `dist/`, which deletes `dist/` files whose source no longer exists. tsc's incremental builds never delete the outputs of files that were moved or renamed, so a checkout that pulls a source reorganization (e.g. `nova_plugin/*.ts` moving into domain directories) would otherwise keep the old flat `dist/**` copies beside the new ones — and jasmine's `dist/**/*_test.js` glob would load and run both. The cleaner runs right before `tsc` and after any step that generates a source file (novadatainterface's `build-defaults`, nova's `generate_build_version.mjs`): tsc's incremental build never re-emits an output it believes is up to date, so an output deleted while its generated source was missing would stay missing. Note that a turbo cache hit replays a build without running it, so a stale file that appears after switching back to an already-cached commit needs `npx turbo run build --force`. If you ever need to wipe by hand anyway (a broken tool, an interrupted build), it is `rm -rf packages/*/dist` or `npm run clean --workspaces --if-present`; the next `npm run build` recreates everything.

#### The synthetic data set

`packages/nova/test_fixtures/synthetic/` is a small, entirely original Nova scenario in the game's own file format — four systems, five stellars (a port, a moon, a hypergate pair, a hidden station), three ship classes with hand-drawn sprites, a blaster / missile / beam / turret / point defence / fighter bay / cloak, two governments, NPC tables, missions, ranks and a default pilot — that loads through the same parser as the real files and needs no copyrighted data. Specs that are about the engine rather than about stock content run on it through `getSyntheticGameData()` (`packages/nova/src/communication/simulation_test_fixture.ts`, whose header has the conversion recipe); `SYNTHETIC` in `packages/novaparse/src/synthetic/universe.ts` names its ids.

The `.ndat` is generated, checked in, and pinned by a spec: after editing the scenario (`packages/novaparse/src/synthetic/`), run `cd packages/novaparse && npm run synthetic-data` and commit the result.

## Deployment

`docker/Dockerfile` builds a production image of the `nova` package (`turbo prune` keeps only what it needs); `docker/docker-compose.yml` runs it on port 8000 with your `packages/nova/Nova_Data` mounted in:

```
docker compose -f docker/docker-compose.yml up --build
```

`deploy_demo.yaml` is the Cloud Build pipeline for the public demo: test, build the image, push it, and deploy it to Cloud Run with the game data mounted from a GCS bucket at `NOVA_DATA_PATH`.

### Topology: one process owns every room
novajs.net is **one server process**. The Cloud Run service `nova` runs with maximum instances 1, set on 2026-11-21 so that every player shares one server. `deploy_demo.yaml` restates it on every deploy (`--max-instances=1`), so a recreated service or a console change cannot drift. Every multiplayer room lives inside that process: each system's rollback relay (input log, tick clock, room seed), its archive, and its membership (`ServerPlugin` and `MultiRoom` in `packages/nova`). Nothing is shared between processes. Two processes accepting players independently would give one system two unrelated rooms, with different clocks, seeds, histories and players. One process rules that out.

During a rolling deploy the old and new revisions overlap for a while: players still connected to the old revision stay there until they disconnect. The two revisions are different builds, and the build-version handshake (`packages/nova/src/common/version_handshake.ts`, see [below](#build-version-and-client-force-reload)) admits a client only to a server of its own build. An old-build client stays on the old revision, and a new page joins the new one. If an old client reconnects, it reaches the new revision and is reloaded onto the new build. So the overlap cannot merge two builds' histories into one room. The players on either side are simply in different rooms until the old revision drains. The handshake cannot separate two revisions of the **same** build, such as a settings-only `gcloud run services update` or a redeploy of the same image. During that overlap, two players in one system can briefly be in two separate rooms. Each room stays self-consistent, so nobody desyncs, but they do not see each other.

Horizontal scaling is **not supported**. Running more than one instance (or more than one server behind a load balancer) would split rooms as described above, and per-client session affinity cannot put two different clients together. The project is moving toward a pure relay with rooms by code ([docs/byo_data.md](./docs/byo_data.md), "Future: code rooms and a pure relay"), not toward a distributed simulation. Cross-process room ownership will be designed only if a measured need appears.

To verify the live setting:

```
gcloud run services describe nova --region us-central1 --format='value(spec.template.metadata.annotations)'
```

Its output includes `autoscaling.knative.dev/maxScale=1` (the annotations are `;`-separated). `GET /serverInfo.json` reports when the serving process started (`started`) and, on Cloud Run, its revision (`revision`, from `K_REVISION`). Every room lives in that process, so a new `started` time means every room was opened afresh.

### Build version and client force-reload
Multiplayer assumes every peer runs the **same build** of NovaJS, and the server enforces it. `npm run build` stamps the build (the commit sha, or `<sha>-dirty-<timestamp>` from a dirty tree) into both the server and the browser bundle. A client announces its stamp when it opens its websocket; if it does not match, the server closes the socket before admitting it to any room and the page shows "Game updated — reloading…" and reloads once to pick up the new bundle. So **redeploying force-reloads connected players** — that is intended, and it is what keeps a stale cached bundle from desyncing against updated peers.

Two consequences while developing:
- The server and the bundle are stamped by the *same* `npm run build`. If you rebuild the client but do not restart the server (or vice versa), connected clients will mismatch. Reloading will not fix it, so after one automatic reload the page shows a persistent "hard-refresh" message instead of looping. Rebuild and restart both, then hard-refresh.
- Rebuilding a dirty tree always produces a new stamp, so every rebuild disconnects and reloads any client that is connected.
- The stamp lives in `packages/nova/src/common/generated_build_version.ts`, which is generated by the build and **gitignored**. On a fresh clone that file does not exist yet, so a bare `npx tsc` (or your editor's TypeScript server) will report it as a missing module until you have run `npm run build` once. `npm test` is unaffected — the test task depends on the build.

See Phase 3 item 7 of [docs/rollback_multiplayer.md](./docs/rollback_multiplayer.md) for the design.

### Performance stats
Development servers only: a production server (`NODE_ENV=production`, including the novajs.net deploy) has no telemetry at all — no route, no sink, and its page tells the client not to sample, so there is no sampler and no preference row. Under a development server every client sends a small performance summary every ~12 s in space (~30 s landed): frame times, the main thread's split, the simulation worker's step cost, entity counts on screen and in the system, and the browser / GPU / build. No pilot name, chat, position or address; the only id is random per page load. Players switch it off with **Preferences > Display > Send performance stats**. The server appends samples to `packages/nova/perf_stats/<date>.jsonl` (gitignored), or writes them to stdout with `NOVA_PERF_STATS=stdout`. `node scripts/perf_stats_report.mjs` (from `packages/nova`) summarizes them per build and session. Details, the log query and a sample report: [docs/perf_stats.md](./docs/perf_stats.md).

## Contributing

Accepting PRs, but this project is still in early stages. Documentation is poor at best. See the issues tab for good first issues (although there might not be any at the moment).


## Project Structure
The project is organized as a monorepo (npm workspaces under `packages/`, built with turborepo) and has several subpackages:
* `nova`: The server, client, and engine for NovaJS.
* `novaparse`: Parses Nova Files and Plug-ins.
* `resource_fork`: Parses Mac resource forks (what `.ndat` files and Plug-ins are made of).
* `novadatainterface`: The interface implemented by `novaparse` and used by `nova`. It's a separate package because it made development easier while the project was using lerna to manage its monorepo, but it could perhaps be merged into `nova` (but this is low priority).
* `nova_ecs`: The Entity Component System used by NovaJS.

(Why does `nova_ecs` use snake case while the others don't? I don't actually know. I should change `novaparse` and `novadatainterface` into `nova_parse` and `nova_data_interface`)

## Known Bugs
* Ship velocity scaling is wrong in that ships are far too fast. I think the scale should be 3/10 of what it currently is, but Nova gives a speed boost to the player when they're not playing in strict mode, so I don't know what the actual scale is. Perhaps the coordinate system needs to be redone so that no scaling is needed for non-player ships?
* Beam weapons do not clip after colliding with a target and instead pass through as if they did not collide (more of a feature that hasn't been implemented yet).
* Beam weapons seem to do too much damage.

## Unsolved Multiplayer Questions
* How will mission strings that significantly change the universe work?
  * Put people in their respective system for every changed system? But then it's not multiplayer.
  * Put everyone in the same system, but make the planets different based on the state of the universe? But there are fleets...
  * Choose a system randomly and put everyone in it?
    * How do you detect which systems are actually just different instances of the same system (e.g. when you complete a certain storyline, certain systems of a specific government get annexed, but they'd need to remain not-taken-over for other players)?
  * This is probably the biggest proplem with multiplayer support, and I welcome any suggestions.
* How will dates work? Realtime is definitely a bad idea for timing missions since it takes time to read the dialogue. Maybe everyone just has a different date that changes normally (when you jump / land)?
* Will there be some form of chat, and if so, where will it be? Perhaps you need to hail other ships to talk to them? Perhaps it's just in the bottom left info area?
* How will hailing other ships be managed when the game can't just pause at any time?
* How will 2x speed work on a client basis? (It probably just won't and will be a server-configured option).
* How should pilot files be saved? How should deaths be handled?





