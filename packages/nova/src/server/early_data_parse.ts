/**
 * Starts the game-data parse worker as early as the server process can:
 * before the server's own module graph (several hundred modules: about
 * 370 ms of a cold start on argosy) is even loaded.
 *
 * server.ts (the entry, `node dist/server.js`) imports only this module,
 * calls {@link startDataParse}, and then dynamically imports
 * server_main.ts, which picks the same worker up with
 * {@link startDataParse} (idempotent: one worker per process). Reading
 * and parsing Nova_Data in the worker therefore overlaps loading the
 * server instead of following it. On a Cloud Run cold start the data is
 * read through a gcsfuse mount, so the overlap is mostly I/O wait, which
 * one vCPU overlaps as well as many.
 *
 * Keep this module's static imports to node built-ins and comlink: every
 * module it pulls in is loaded before the worker starts.
 */
import * as Comlink from 'comlink';
import nodeEndpointImport from 'comlink/dist/umd/node-adapter.js';
import fs from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';
import type { NovaParseWorkerApi } from './parsing/nova_parse_worker.js';

const nodeEndpoint = nodeEndpointImport as unknown as typeof nodeEndpointImport.default;

export interface DataParse {
    /** Where the game data is read from (NOVA_DATA_PATH, else the
     * settings' relativeDataPath from dist/, else ../Nova_Data). */
    readonly novaDataPath: string;
    /** A relay-only server (NOVA_BYO_ONLY): no data is read, no worker. */
    readonly byoOnly: boolean;
    /** The parse worker's API, when there is data to read. */
    readonly api?: Comlink.Remote<NovaParseWorkerApi>;
    /** The worker's `init(novaDataPath)`, already called; await it before
     * using {@link api}. A rejection (a plug-in name conflict,
     * load_nova_parse.ts) is the caller's to handle. */
    readonly init?: Promise<void>;
}

let started: DataParse | undefined;

/** The server's data parse, started on the first call (`distDir` is the
 * directory of dist/server.js, which the data and settings paths are
 * relative to). */
export function startDataParse(distDir: string): DataParse {
    if (started) {
        return started;
    }
    // The same rules server_main.ts applies (it also validates the whole
    // settings file and refuses to start on a malformed one).
    let relativeDataPath: unknown;
    try {
        relativeDataPath = JSON.parse(fs.readFileSync(
            path.join(distDir, '../settings/server.json'), 'utf8'))?.relativeDataPath;
    } catch {
        relativeDataPath = undefined;
    }
    const novaDataPath = process.env.NOVA_DATA_PATH
        ? process.env.NOVA_DATA_PATH
        : path.join(distDir, typeof relativeDataPath === 'string'
            ? relativeDataPath : '../Nova_Data');
    const byoOnly = process.env.NOVA_BYO_ONLY === '1'
        || process.env.NOVA_BYO_ONLY === 'true';
    if (byoOnly) {
        started = { novaDataPath, byoOnly };
        return started;
    }
    // Before the slow part, so a launch that waits on it says what for.
    console.log(`reading game data from ${novaDataPath}…`);
    // No `stdout`/`stderr: true`: the worker's console output (plug-in
    // load diagnostics, see nova_parse_worker.ts) is piped into this
    // process's, i.e. the server log.
    const worker = new Worker(path.join(
        distDir, 'src/server/parsing/nova_parse_worker_bundle.cjs'));
    const api = Comlink.wrap<NovaParseWorkerApi>(nodeEndpoint(worker));
    const init = api.init(novaDataPath);
    // Awaited (and its rejection handled) by server_main.ts once it has
    // loaded; until then a rejection must not count as unhandled.
    init.catch(() => { });
    started = { novaDataPath, byoOnly, api, init };
    return started;
}
