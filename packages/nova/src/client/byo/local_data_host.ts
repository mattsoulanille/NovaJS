/**
 * ============================================================================
 * The page's local data host (bring-your-own data, docs/byo_data.md)
 * ============================================================================
 *
 * With the player's own folder mounted, this page is its own game-data
 * server. The service worker (pwa/service_worker.ts) catches every game-
 * data URL the page or its workers ask for — the JSON routes, the batch
 * POST, the PICT / sprite-sheet PNGs, the sounds, the title music, the
 * race movies — answers what it already has from its response cache, and
 * posts the rest here; this host answers them from the parse worker
 * (data_worker_entry.ts), or straight from the folder for the raw files.
 *
 * The parse starts as soon as the mount knows the load is cold (a file
 * not in the digest cache: boot.ts starts it alongside the fingerprint),
 * else on the first request the cache cannot answer, or a few seconds
 * after a warm load, so a later miss is quick.
 */
import * as Comlink from 'comlink';
import type { BlobDataSource } from 'novaparse/data_source';
import type { NovaSubPaths } from 'novaparse/id_space_handler';
import type {
    DataFingerprintJson, GameDataRouteResponse,
} from '../../common/game_data_routes.js';
import { MOVIE_PATH_PREFIX } from '../../common/movie_paths.js';
import type { DataWorkerApi, DataWorkerLoadResult } from './data_worker_entry.js';
import { BYO_REQUEST, BYO_HOST, ByoRequestMessage } from './sw_protocol.js';

export const DATA_WORKER_URL = '/byo_data_worker_bundle.js';
export const TITLE_MUSIC_FILE = 'Nova Files/Nova Music.mp3';

export class LocalDataHost {
    private worker?: Worker;
    private api?: Comlink.Remote<DataWorkerApi>;
    private loading?: Promise<DataWorkerLoadResult>;
    /** This page's id as the service worker knows it (set by attach). */
    clientId?: string;
    /** When the parse finished, and what it found (for the console / harness). */
    loadResult?: DataWorkerLoadResult & { totalMs: number };

    /**
     * The mounted data's fingerprint: set once the mount has computed it,
     * before attach (the parse may already be running by then).
     */
    fingerprint?: DataFingerprintJson;
    /** What the service worker caches the answers under (mount.ts); the
     * fingerprint if unset. Set with it. */
    cacheKey?: string;

    constructor(readonly source: BlobDataSource,
        readonly subPaths: NovaSubPaths,
        fingerprint?: DataFingerprintJson) {
        this.fingerprint = fingerprint;
    }

    /** Starts (once) and awaits the parse worker's load. */
    ensureLoaded(): Promise<DataWorkerLoadResult> {
        if (!this.loading) {
            const start = performance.now();
            this.worker = new Worker(DATA_WORKER_URL, { type: 'module' });
            this.api = Comlink.wrap<DataWorkerApi>(this.worker);
            this.loading = this.api.load(this.source.entries(), this.subPaths)
                .then(result => {
                    this.loadResult = { ...result, totalMs: performance.now() - start };
                    console.log(`Your EV Nova folder: parsed ${result.systems} systems, `
                        + `${result.ships} ships in ${Math.round(result.parseMs)} ms `
                        + `(+${Math.round(result.preloadMs)} ms preload)`);
                    for (const skipped of result.report.skippedFiles) {
                        // A readme or picture is no problem: info, not a warning.
                        (skipped.notAPlugin ? console.info : console.warn)(
                            `Skipped ${skipped.path}: ${skipped.reason}`);
                    }
                    return result;
                });
            this.loading.catch(e => console.error('Parsing your EV Nova folder failed:', e));
        }
        return this.loading;
    }

    private disposed = false;
    private messageListener?: (event: MessageEvent) => void;

    /** Stops answering and ends the parse worker (a scenario that failed). */
    dispose(): void {
        this.disposed = true;
        this.worker?.terminate();
        if (this.messageListener) {
            navigator.serviceWorker.removeEventListener('message', this.messageListener);
        }
    }

    /** Answers one request the service worker could not answer itself. */
    async handle(method: string, pathname: string, body?: string):
        Promise<GameDataRouteResponse> {
        if (pathname === '/title_music.mp3') {
            return this.rawFile(TITLE_MUSIC_FILE, 'audio/mpeg');
        }
        if (pathname.startsWith(MOVIE_PATH_PREFIX)) {
            const name = decodeURIComponent(pathname.slice(MOVIE_PATH_PREFIX.length));
            return this.rawFile('Nova Files/' + name, 'video/quicktime');
        }
        if (pathname === '/gameData/dataFingerprint.json' && this.fingerprint) {
            return {
                status: 200, contentType: 'application/json; charset=utf-8',
                body: JSON.stringify(this.fingerprint),
            };
        }
        await this.ensureLoaded();
        return this.api!.handle(method, pathname, body);
    }

    private async rawFile(path: string, contentType: string):
        Promise<GameDataRouteResponse> {
        const entry = this.source.entry(path) ?? this.source.entries().find(e =>
            e.path.toLowerCase() === path.toLowerCase());
        if (!entry) {
            return { status: 404, contentType: 'text/plain', body: 'No ' + path };
        }
        const data = entry.data;
        const body = data instanceof Blob ? await data.arrayBuffer()
            : data instanceof ArrayBuffer ? data : data.slice().buffer;
        return { status: 200, contentType, body };
    }

    /**
     * Answers the service worker's forwarded requests and tells it this
     * page hosts data with this fingerprint. Resolves once the service
     * worker has acknowledged.
     */
    async attach(registration: ServiceWorkerRegistration): Promise<void> {
        this.messageListener = event => {
            const message = event.data as ByoRequestMessage | undefined;
            if (message?.type !== BYO_REQUEST || this.disposed) {
                return;
            }
            const port = event.ports[0];
            this.handle(message.method, message.pathname, message.body).then(
                response => port.postMessage(response,
                    typeof response.body === 'string' ? [] : [response.body]),
                e => port.postMessage({
                    status: 500, contentType: 'text/plain',
                    body: 'Local data host failed: ' + String(e),
                }));
        };
        navigator.serviceWorker.addEventListener('message', this.messageListener);
        const fingerprint = this.cacheKey ?? this.fingerprint?.fingerprint;
        if (!fingerprint) {
            throw new Error('The data host has no fingerprint to attach with');
        }
        const worker = navigator.serviceWorker.controller ?? registration.active;
        if (!worker) {
            throw new Error('No active service worker to serve your files through');
        }
        await new Promise<void>((resolve, reject) => {
            const channel = new MessageChannel();
            const timer = setTimeout(() => reject(new Error(
                'The service worker did not answer')), 10_000);
            channel.port1.onmessage = event => {
                clearTimeout(timer);
                this.clientId = (event.data as { clientId?: string })?.clientId;
                resolve();
            };
            worker.postMessage({ type: BYO_HOST, fingerprint },
                [channel.port2]);
        });
    }
}
