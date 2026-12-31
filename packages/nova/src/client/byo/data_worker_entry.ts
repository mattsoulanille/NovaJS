/**
 * The bring-your-own-data parse worker (docs/byo_data.md): the player's
 * own Nova Files and plug-ins, parsed in a Web Worker by the same
 * NovaParse + GameDataAggregator the game server runs, answering the same
 * game-data requests (common/game_data_routes.ts) for the page's local
 * data host (local_data_host.ts), which the service worker hands every
 * game-data URL the page or its workers ask for.
 *
 * Bundled for the browser by esbuild.config.js (pngjs -> its browser
 * build; node builtins external: novaparse only reaches them on its node
 * paths, never here).
 */
import * as Comlink from 'comlink';
import { NovaParse } from 'novaparse';
import { BlobDataEntry, BlobDataSource } from 'novaparse/data_source';
import type { DataLoadReport, NovaSubPaths } from 'novaparse/id_space_handler';
import { GameDataAggregator } from '../../server/parsing/game_data_aggregator.js';
import { SystemResourceCache } from '../../server/system_resources.js';
import {
    DataFingerprintJson, GameDataRouteResponse, handleGameDataRequest,
} from '../../common/game_data_routes.js';
import { GameTablesCache } from '../../rust_engine/game_tables.js';
import { EmbeddedObjectsData } from './embedded_objects_data.js';
import {
    makeSheetPool, serveSheetJobs, SHEET_WORKER_QUERY, sheetWorkerCount,
} from './sheet_pool.js';
// esbuild.config.js `nova-objects`: packages/nova/objects, embedded.
import objectFiles from 'nova-objects';

export interface DataWorkerLoadResult {
    /** ms to read and parse every file into the id space. */
    parseMs: number;
    /** ms more to build the preload bundle (every ship and outfit). */
    preloadMs: number;
    report: DataLoadReport;
    systems: number;
    ships: number;
}

let context: {
    gameData: GameDataAggregator,
    systemResources: SystemResourceCache,
    dataFingerprint?: Promise<DataFingerprintJson>,
    engineTables: GameTablesCache,
} | undefined;
let loaded: Promise<DataWorkerLoadResult> | undefined;

const api = {
    /**
     * Parses `entries` (the picked folder's files: paths under it, with
     * "Nova Files" and "Plug-ins" as the loader expects) and resolves once
     * the id space and the preload bundle are built.
     */
    load(entries: BlobDataEntry[], subPaths: NovaSubPaths): Promise<DataWorkerLoadResult> {
        if (loaded) {
            return loaded;
        }
        loaded = (async () => {
            const start = performance.now();
            const source = new BlobDataSource(entries, 'your EV Nova folder');
            // Sprite sheets convert on a pool of workers running this
            // bundle with `?sheets` (sheet_pool.ts).
            const sheetWorkerUrl = new URL(self.location.pathname
                + '?' + SHEET_WORKER_QUERY, self.location.origin).href;
            const novaParse = new NovaParse('', false, subPaths, source, {
                spriteSheetConverter: makeSheetPool(sheetWorkerUrl,
                    sheetWorkerCount(navigator.hardwareConcurrency)),
            });
            const gameData = new GameDataAggregator(
                [new EmbeddedObjectsData(objectFiles), novaParse]);
            context = {
                gameData,
                // No dataFingerprint: the page's data host answers that
                // route itself (local_data_host.ts).
                systemResources: new SystemResourceCache(gameData),
                // Made when somebody asks: only a page that plays on the
                // Rust engine does.
                engineTables: new GameTablesCache(gameData),
            };
            const ids = await gameData.ids;
            const parsed = performance.now();
            await gameData.preloadData;
            const preloaded = performance.now();
            return {
                parseMs: parsed - start,
                preloadMs: preloaded - parsed,
                report: await novaParse.loadReport,
                systems: ids.System.length,
                ships: ids.Ship.length,
            };
        })();
        loaded.catch(() => { loaded = undefined; });
        return loaded;
    },

    /** One game-data request, answered as the server would. */
    async handle(method: string, pathname: string, body?: string):
        Promise<GameDataRouteResponse> {
        if (!loaded || !context) {
            return { status: 503, contentType: 'text/plain', body: 'Game data not loaded' };
        }
        await loaded;
        const response = await handleGameDataRequest(context, method, pathname, body)
            ?? { status: 404, contentType: 'text/plain', body: 'Not a game-data route' };
        if (typeof response.body === 'string') {
            return response;
        }
        // A binary answer (an image, a sound, the engine's tables) is a CACHED
        // buffer: transfer a copy, never it. Transferring it detached the
        // cache's copy, so any second answer of the same image from here
        // would have been empty or failed to clone.
        const copy = response.body.slice(0);
        return Comlink.transfer({ ...response, body: copy }, [copy]);
    },
};

export type DataWorkerApi = typeof api;

if (new URLSearchParams(self.location.search).has(SHEET_WORKER_QUERY)) {
    serveSheetJobs(self as unknown as Parameters<typeof serveSheetJobs>[0]);
} else {
    Comlink.expose(api);
}
