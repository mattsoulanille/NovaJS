/**
 * The server. Started by server.ts, which has already started the game
 * data parse (src/server/early_data_parse.ts) before loading this module.
 */
import express from "express";
import { isLeft } from "fp-ts/lib/Either.js";
import fs from "fs";
import http from "http";
import * as t from 'io-ts';
import { MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { World } from "nova_ecs/world";
import path from "path";
import { fileURLToPath } from 'url';
import { v4 } from "uuid";
import { CommunicatorServer } from "./src/communication/communicator_server.js";
import { MultiRoom } from './src/communication/multi_room_communicator.js';
import { RelayInputAllowance } from "./src/communication/relay_input_limits.js";
import { SocketChannelServer } from "./src/communication/socket_channel_server.js";
import { ClientConfig, clientConfigFor } from "./src/common/client_config.js";
import { SimulationGameDataResource } from './src/nova_plugin/core/index.js';
import { makeShip } from "./src/nova_plugin/ship/index.js";
import { SIMULATION_STEP_MS } from "./src/nova_plugin/make_system.js";
import { MultiRoomResource, NovaPlugin } from './src/nova_plugin/nova_plugin.js';
import {
    DesyncRecorderResource, InputAllowanceResource, parseRoomSeedSetting,
    RelayRegistry, RelayRegistryResource, RoomRulesResource, RoomSeedResource,
    ServerDataResource, ServerPlugin,
} from "./src/nova_plugin/server_plugin.js";
import { DesyncRecorder } from "./src/server/desync_recorder.js";
import {
    prefix as gameDataPrefix, roomDataPath, serverDataContentsPath,
} from "./src/common/game_data_paths.js";
import type { DataFingerprintJson } from "./src/common/game_data_routes.js";
import { parseRoomRules } from "./src/nova_plugin/core/index.js";
import { NovaRepl } from "./src/server/nova_repl.js";
import { FilesystemData } from "./src/server/parsing/filesystem_data.js";
import { GameDataAggregator } from "./src/server/parsing/game_data_aggregator.js";
import { startDataParse } from "./src/server/early_data_parse.js";
import { setupRoutes } from "./src/server/setup_routes.js";
import {
    CompressedFileCache, REVALIDATE_CACHE_CONTROL,
} from "./src/server/http_compression.js";
import { engineLogLine, registerEngineRoutes } from "./src/server/engine_routes.js";
import { registerVersionRoute } from "./src/server/version_route.js";
import { registerMovieRoute } from "./src/server/movie_route.js";
import { installPerfStats } from "./src/server/perf_stats_route.js";
import { BUILD_VERSION } from "./src/common/generated_build_version.js";

const Settings = t.partial({
    port: t.number,
    relativeDataPath: t.string,
    // The room rules (src/nova_plugin/core/room_rules.ts), parsed
    // leniently by parseRoomRules.
    roomRules: t.unknown,
});
type Settings = t.TypeOf<typeof Settings>;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const serverSettingsPath = path.join(__dirname, "../settings/server.json");
const maybeSettings = Settings.decode(
    JSON.parse(fs.readFileSync(serverSettingsPath, "utf8")) as unknown);

if (isLeft(maybeSettings)) {
    throw new Error('Failed to parse settings');
}

const settings = maybeSettings.right;
const port = process.env.PORT
    ? parseInt(process.env.PORT, 10)
    : settings.port ?? 8000;
// The data path (NOVA_DATA_PATH, else settings.relativeDataPath from
// dist/, else ../Nova_Data) and, unless this is a relay-only server, the
// parse worker reading it: both from server.ts, which started the parse
// before this module loaded (src/server/early_data_parse.ts).
const dataParse = startDataParse(__dirname);
// (Its path is in the log already: early_data_parse.ts announces the read.)
const novaDataPath = dataParse.novaDataPath;
// A relay-only server (bring-your-own data, docs/byo_data.md): it reads no
// game data at all. Every player brings their own Nova files; the server
// serves the app, relays rooms (opened on demand, unarchived) and pins
// each room to its first joiner's data.
const byoOnly = dataParse.byoOnly;
if (byoOnly) {
    console.log('NOVA_BYO_ONLY: relay-only server, no game data is read');
}

const app = express();
const httpServer = http.createServer(app);

console.log("build version: " + BUILD_VERSION);

// The dev/production switch is NODE_ENV (`npm run start:prod` sets it).
// The socket layer and the performance stats follow it here, and the same
// config is announced to every client in the page it serves (setupRoutes
// below), so both ends always agree without a rebuild. See
// common/client_config.ts and wire_send_policy.ts.
// The bring-your-own-files features follow it too, with NOVA_BYO /
// NOVA_BYO_ONLY overriding (client_config.ts byoFor): off on novajs.net.
const clientConfig: ClientConfig = clientConfigFor(process.env);
console.log(`wire send policy: ${clientConfig.wireSendPolicy} `
    + `(NODE_ENV=${process.env.NODE_ENV ?? ''})`);
console.log(`bring-your-own files: ${clientConfig.byo ? 'on' : 'off'} `
    + `(NODE_ENV=${process.env.NODE_ENV ?? ''}, NOVA_BYO=${process.env.NOVA_BYO ?? ''}, `
    + `NOVA_BYO_ONLY=${process.env.NOVA_BYO_ONLY ?? ''})`);

// The client's build-version preflight. Registered here, before
// setupRoutes' catch-all `/` handler, for the same reason the title-music
// route below is. This route only REPORTS the build; the enforcement is
// the websocket admission check in SocketChannelServer, which is given the
// same stamp.
registerVersionRoute(app, BUILD_VERSION);

// The Rust engine, if this server was built with it (npm run build:rust).
registerEngineRoutes(app, path.join(__dirname, 'rust'));
void engineLogLine(path.join(__dirname, 'rust')).then(line => console.log(line));

// What a page needs to know before it picks its data source (bring-your-
// own data, docs/byo_data.md): whether this server serves game data at
// all. Never answered by the page's service worker. Also a diagnostic of
// the one-process topology (README "Topology: one process owns every
// room", #406): when this process started, and on Cloud Run the revision
// serving it (K_REVISION). Every room lives in this process, so a
// changed start time means every room was opened afresh.
const processStarted = new Date().toISOString();
app.get('/serverInfo.json', (_req, res) => {
    res.set('Cache-Control', 'no-cache').send({
        build: BUILD_VERSION, hasData: !byoOnly, started: processStarted,
        ...(process.env.K_REVISION ? { revision: process.env.K_REVISION } : {}),
    });
});

// The game data a multiplayer room is pinned to (`null` when it is not),
// so a bring-your-own-data client can tell, before it enters, whether
// its files match the room's — and which do not (docs/byo_data.md).
const relayRegistry = new RelayRegistry();
app.get(roomDataPath + ':room.json', (req, res) => {
    res.set('Cache-Control', 'no-store')
        .json(relayRegistry.roomData(req.params.room) ?? null);
});
// One plug-in of the server's own data, resource by resource ([type, id,
// name, data hash]; `null` when the server loads no such plug-in): what a
// client whose copy differs fetches to name the resources that do.
let serverDataContents: ((prefix: string) => Promise<unknown[] | undefined>) | undefined;
app.get(serverDataContentsPath + ':prefix.json', (req, res) => {
    void (serverDataContents?.(req.params.prefix) ?? Promise.resolve(undefined))
        .then(list => res.json(list ?? null), () => res.status(500).end());
});
if (byoOnly) {
    // No game data here: say so, rather than let the catch-all page
    // route answer a data URL with index.html.
    app.use([gameDataPrefix, '/preloadData.json', '/title_music.mp3', '/movies/'],
        (_req, res) => {
            res.status(404).send('This server has no game data: bring your own.');
        });
}

// Performance stats (docs/perf_stats.md), DEVELOPMENT SERVERS ONLY: POST
// /perf_stats, validated and rate-limited, to perf_stats/<date>.jsonl (or
// stdout, per NOVA_PERF_STATS). A production server makes no sink and
// refuses the route, and its page tells the client not to sample (the
// clientConfig above). Before setupRoutes' catch-all too.
console.log(`perf stats: ${installPerfStats(app, {
    enabled: clientConfig.perfStats,
    env: process.env,
    defaultDir: path.join(__dirname, "../perf_stats"),
})}`);

// The title screen streams the original's theme, `Nova Music.mp3`, straight
// from the game data. It's a plain ~9 MB mp3 (not a `snd` resource), so it
// deliberately skips the parsed-resource pipeline: one whitelisted static
// route, NOT the whole data directory. Registered here (before setupRoutes'
// catch-all `/` handler) so it wins, and served with `sendFile` so the
// browser gets Range support (streaming + looping) and a cache header.
const novaMusicPath = path.join(novaDataPath, "Nova Files", "Nova Music.mp3");
app.get("/title_music.mp3", (_req, res) => {
    res.sendFile(novaMusicPath, { maxAge: "1d" }, (err) => {
        if (err && !res.headersSent) {
            // A conversion may ship no theme (Colosseum, Starfleet
            // Adventures): that is "no music" (title_music.ts stays silent
            // on it), not a missing page for the console to report.
            res.status((err as NodeJS.ErrnoException).code === "ENOENT"
                ? 204 : 404).end();
        }
    });
});

// The Smooth ship rotation worker (src/display/smooth_rotation.ts
// SMOOTH_ROTATION_WORKER_URL), a module worker bundled beside the browser
// bundle; no-cache like the bundles (setup_routes.ts), before the
// catch-all.
const workerBundleFileCache = new CompressedFileCache();
for (const [file, contentType] of [
    ["smooth_rotation_worker_bundle.js", "application/javascript; charset=utf-8"],
    ["smooth_rotation_worker_bundle.js.map", "application/json; charset=utf-8"],
    // The 3D model renderer, loaded once a ship has a model to draw
    // (src/display/models/model_library.ts).
    ["model_renderer_bundle.js", "application/javascript; charset=utf-8"],
    ["model_renderer_bundle.js.map", "application/json; charset=utf-8"],
] as const) {
    const filePath = path.join(__dirname, "src/display", file);
    app.get("/" + file, (req, res) => {
        void workerBundleFileCache.sendFile(
            req, res, filePath, contentType, REVALIDATE_CACHE_CONTROL);
    });
}

// The Galactic Racing Network's race movies (the dësc MovieFile field's
// "Race N.mov"), straight from the same folder: src/server/movie_route.ts.
registerMovieRoute(app, path.join(novaDataPath, "Nova Files"));

const filesystemDataPath = path.join(__dirname, "../objects");
const filesystemData = new FilesystemData(filesystemDataPath);

const htmlPath = path.join(__dirname, "../src/index.html");
const bundlePath = path.join(__dirname, "src/browser_bundle.js");
const bundleMapPath = path.join(__dirname, "src/browser_bundle.js.map");
const simulationWorkerBundlePath = path.join(__dirname, "src/communication/simulation_bridge_browser_worker_bundle.js");
const simulationWorkerBundleMapPath = path.join(__dirname, "src/communication/simulation_bridge_browser_worker_bundle.js.map");
const clientSettingsDir = path.join(__dirname, "../settings");


// One per-socket `inputs` budget (#473), shared between SocketChannelServer
// (pre-decode size and rate gates) and ServerPlugin's room relays.
const inputAllowance = new RelayInputAllowance();

// Passing the build stamp arms the version gate: a client that announces a
// different build (or none) is closed before it is admitted, so it can
// never reach a room and desync against updated peers.
const channel = new SocketChannelServer({
    server: httpServer,
    buildVersion: BUILD_VERSION,
    sendPolicy: clientConfig.wireSendPolicy,
    inputAllowance,
});

let world: World;
let systemWorld: World;
const repl = new NovaRepl();

let communicator: CommunicatorServer;
async function startGame() {
    // The novaparse worker server.ts started (early_data_parse.ts); its
    // console output (plug-in load diagnostics, see nova_parse_worker.ts)
    // is piped into this process's, i.e. the server log.
    let gameData: GameDataAggregator;
    let dataFingerprint: Promise<DataFingerprintJson> | undefined;
    if (byoOnly) {
        gameData = new GameDataAggregator([filesystemData]);
    } else {
        // Since the process started: the parse began before this module
        // loaded.
        const parseStart = 0;
        const novaParseWorkerApi = dataParse.api!;

        await dataParse.init;
        console.log(`game data parsed ${Math.round(performance.now() - parseStart)} ms `
            + `after the server process started; fingerprinting it…`);
        const novaFileData = await novaParseWorkerApi.novaParse;
        //const novaFileData = new NovaParse(novaDataPath, false);
        if (!novaFileData) {
            throw new Error("Expected novaparse worker to be defined");
        }
        gameData = new GameDataAggregator([filesystemData, novaFileData]);
        // The fingerprint of the files the server loaded (docs/
        // byo_data.md): what a client playing on them declares, and what
        // every archived room is pinned to.
        const fingerprintStart = performance.now();
        dataFingerprint = novaParseWorkerApi.dataFingerprint();
        const fingerprint = await dataFingerprint;
        console.log(`game data fingerprint ${fingerprint.fingerprint} `
            + `(${fingerprint.plugins.length} plug-ins incl. Nova Files, `
            + `${fingerprint.plugins.reduce((n, p) => n + p.count, 0)} resources, `
            + `${Math.round(performance.now() - fingerprintStart)} ms after the `
            + `parser was up; data load + fingerprint ${Math.round(performance.now() - parseStart)} ms)`);
        serverDataContents = prefix => novaParseWorkerApi.dataContents(prefix);
    }
    repl.repl.context.gameData = gameData;
    repl.repl.context.makeShip = makeShip;

    setupRoutes(
        gameData,
        app,
        htmlPath,
        bundlePath,
        bundleMapPath,
        simulationWorkerBundlePath,
        simulationWorkerBundleMapPath,
        clientSettingsDir,
        clientConfig,
        dataFingerprint,
        {
            // Bring-your-own data and the installable app (docs/byo_data.md).
            '/boot_bundle.js': path.join(__dirname, 'src/boot_bundle.js'),
            '/boot_bundle.js.map': path.join(__dirname, 'src/boot_bundle.js.map'),
            '/byo_data_worker_bundle.js': path.join(__dirname, 'src/byo_data_worker_bundle.js'),
            '/byo_data_worker_bundle.js.map': path.join(__dirname, 'src/byo_data_worker_bundle.js.map'),
            '/service_worker.js': path.join(__dirname, 'src/service_worker.js'),
            '/manifest.webmanifest': path.join(__dirname, '../src/pwa/manifest.webmanifest'),
            '/icons/icon-192.png': path.join(__dirname, 'icons/icon-192.png'),
            '/icons/icon-512.png': path.join(__dirname, 'icons/icon-512.png'),
        },
    );

    httpServer.listen(port, function () {
        console.log(`listening at port ${port} (${Math.round(performance.now())} ms `
            + `after the server process started)`);
    });

    communicator = new CommunicatorServer(channel);
    const multiRoom = new MultiRoom(communicator);
    // TODO: Don't just give the server the 'server' uuid

    world = new World();
    if (!byoOnly) {
        world.resources.set(SimulationGameDataResource, gameData);
        world.resources.set(ServerDataResource, await dataFingerprint!);
    }
    world.resources.set(RelayRegistryResource, relayRegistry);
    world.resources.set(InputAllowanceResource, inputAllowance);
    // The black-box recorder: every desync conviction becomes a
    // timestamped directory under desyncs/ for offline analysis.
    // Each incident records the content fingerprint of its room's data
    // (#407): the room's pinned declaration, else this one, the same
    // fingerprint the relay's data gate compares (computed once above).
    const desyncRecorder = new DesyncRecorder();
    if (!byoOnly) {
        desyncRecorder.gameData = await dataFingerprint!;
    }
    world.resources.set(DesyncRecorderResource, desyncRecorder);
    // No legacy delta-sync multiplayer plugin on this world: rollback
    // rooms (ServerPlugin's per-system RollbackRelay + RoomArchive)
    // replaced it, and it has since been deleted from nova_ecs (#317;
    // its message handler applied `remove` and `state` from ANY peer).
    // Nothing reads this world's entities; ServerPlugin only needs the
    // resources set here.
    world.resources.set(MultiRoomResource, multiRoom);
    // Each room instance's seed (#140): fresh per room unless
    // NOVA_ROOM_SEED pins it ('off' = the fixed system-id genesis).
    world.resources.set(RoomSeedResource,
        parseRoomSeedSetting(process.env.NOVA_ROOM_SEED));
    // The room rules every room of this server runs (room_rules.ts).
    const roomRules = parseRoomRules(settings.roomRules, {
        limits: process.env.NOVA_ROOM_LIMITS,
        wormholes: process.env.NOVA_ROOM_WORMHOLES,
        pointDefense: process.env.NOVA_ROOM_POINT_DEFENSE,
        massTrick: process.env.NOVA_ROOM_MASS_TRICK,
    });
    console.log(`room rules: ${JSON.stringify(roomRules)}`);
    world.resources.set(RoomRulesResource, roomRules);
    await world.addPlugin(NovaPlugin);

    repl.repl.context.world = world;

    await world.addPlugin(ServerPlugin);
    repl.repl.context.addEnemy = async (id?: string) => {
        const ids = await gameData.ids;
        id = id ?? ids.Ship[Math.floor(Math.random() * ids.Ship.length)];
        const randomShip = await gameData.data.Ship.get(id);
        const ship = makeShip(randomShip);
        ship.components.set(MultiplayerData, {
            owner: 'server',
        });
        //systemWorld.entities.set(v4(), ship);
        world.entities.set(v4(), ship);
    }

    stepper();
}

// The simulation worlds run on a fixed timestep, so convert real
// elapsed time into a whole number of world steps and carry the
// remainder. Catch-up is bounded both in total debt and per timer
// callback so stepping never starves the server's event loop (it also
// serves HTTP requests for game assets).
const MAX_CATCHUP_STEPS = 4;
const MAX_STEPS_PER_CALLBACK = 2;
let stepTimeDebt = 0;
let lastStepTime: number | undefined;
function stepper() {
    const now = performance.now();
    if (lastStepTime !== undefined) {
        stepTimeDebt += now - lastStepTime;
    }
    lastStepTime = now;
    stepTimeDebt = Math.min(stepTimeDebt, SIMULATION_STEP_MS * MAX_CATCHUP_STEPS);
    let steps = Math.min(Math.floor(stepTimeDebt / SIMULATION_STEP_MS),
        MAX_STEPS_PER_CALLBACK);
    stepTimeDebt -= steps * SIMULATION_STEP_MS;
    while (steps > 0) {
        world.step();
        steps--;
    }
    setTimeout(stepper, SIMULATION_STEP_MS);
}

startGame().catch((err) => {
    console.error("Failed to start game server:", err);
    process.exit(1);
});
