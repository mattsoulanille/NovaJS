/**
 * ============================================================================
 * The service worker: installable app shell + bring-your-own data
 * ============================================================================
 *
 * Two jobs (docs/byo_data.md):
 *
 * 1. THE APP SHELL, so the installed app starts with no network. Every
 *    file the page needs (index.html, the bundles, the settings, the
 *    manifest and icons) is precached under the BUILD STAMP at install;
 *    while online they are fetched network-first (so a deploy is picked
 *    up exactly as before — the version handshake still decides), and
 *    offline they come from the cache. A new build is a new service
 *    worker (its stamp is in its own bytes), which takes over at once and
 *    drops the old build's caches.
 *
 * 2. BRING-YOUR-OWN DATA. A page that mounted the player's own Nova folder
 *    says so (BYO_HOST, with the data's fingerprint). From then on every
 *    game-data URL that page — or a worker it started with `?byoHost=<its
 *    id>` — asks for is answered locally: from the response cache for that
 *    build and fingerprint when it is there, else by the page's local data
 *    host (client/byo/local_data_host.ts), whose answer is cached. A page
 *    that mounted nothing gets the server's data as before.
 */
import { BUILD_VERSION } from '../common/generated_build_version.js';
import { batchPath, dataPath } from '../common/game_data_paths.js';
import { isGameDataRoute } from '../common/game_data_routes.js';
import { MOVIE_PATH_PREFIX } from '../common/movie_paths.js';
import {
    BYO_HOST, BYO_HOST_PARAM, BYO_REQUEST, ByoRequestMessage,
} from '../client/byo/sw_protocol.js';
import { keptAnswer } from './kept_answer.js';

// The few service-worker types used here, declared locally: the package
// compiles against lib.dom, and lib.webworker cannot be mixed into it.
interface ExtendableEvent extends Event {
    waitUntil(promise: Promise<unknown>): void;
}
interface ExtendableMessageEvent extends ExtendableEvent {
    readonly data: unknown;
    readonly source: Client | null;
    readonly ports: readonly MessagePort[];
}
interface FetchEvent extends ExtendableEvent {
    readonly request: Request;
    readonly clientId: string;
    readonly resultingClientId: string;
    respondWith(response: Promise<Response> | Response): void;
}
interface Client {
    readonly id: string;
    readonly url: string;
    readonly type: 'window' | 'worker' | 'sharedworker';
    postMessage(message: unknown, transfer?: Transferable[]): void;
}
interface ServiceWorkerSelf {
    readonly location: Location;
    readonly clients: {
        get(id: string): Promise<Client | undefined>;
        claim(): Promise<void>;
    };
    skipWaiting(): Promise<void>;
    addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
    addEventListener(type: 'message', listener: (event: ExtendableMessageEvent) => void): void;
    addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
}
declare const self: ServiceWorkerSelf;
/** esbuild.config.js: the shell's paths (settings files included). */
declare const NOVA_SHELL_FILES: string[];

/** Kept once the page has asked for it, not precached: most players have no
 * 3D model, and never need the renderer (display/models/model_library.ts). */
const SHELL_FILES_ON_USE = ['/model_renderer_bundle.js'];

const SHELL_CACHE = `novajs-shell-${BUILD_VERSION}`;
const DATA_CACHE_PREFIX = `novajs-data-${BUILD_VERSION}-`;
const STATE_CACHE = 'novajs-byo-state';
const HOSTS_KEY = '/__byo/hosts';
const FORWARD_TIMEOUT_MS = 180_000;

/** Which page hosts which fingerprint: page client id -> fingerprint. */
let hosts: Map<string, string> | undefined;

async function loadHosts(): Promise<Map<string, string>> {
    if (!hosts) {
        // The worker can be stopped and restarted at any time; the
        // registrations outlive it in the cache.
        hosts = new Map();
        try {
            const saved = await (await caches.open(STATE_CACHE)).match(HOSTS_KEY);
            if (saved) {
                for (const [id, fingerprint] of await saved.json() as [string, string][]) {
                    hosts.set(id, fingerprint);
                }
            }
        } catch (e) {
            console.warn('service worker: could not read the data hosts', e);
        }
    }
    return hosts;
}

async function saveHosts() {
    const map = await loadHosts();
    // Forget pages that are gone.
    for (const id of [...map.keys()]) {
        if (!await self.clients.get(id)) {
            map.delete(id);
        }
    }
    await (await caches.open(STATE_CACHE)).put(HOSTS_KEY,
        new Response(JSON.stringify([...map])));
}

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(SHELL_CACHE);
        // `reload`: past the HTTP cache, so the shell is this build's.
        await cache.addAll(NOVA_SHELL_FILES.map(url =>
            new Request(url, { cache: 'reload' })));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            const oldShell = name.startsWith('novajs-shell-') && name !== SHELL_CACHE;
            const oldData = name.startsWith('novajs-data-')
                && !name.startsWith(DATA_CACHE_PREFIX);
            if (oldShell || oldData) {
                await caches.delete(name);
            }
        }
        await self.clients.claim();
    })());
});

self.addEventListener('message', event => {
    const data = event.data as { type?: string, fingerprint?: string } | undefined;
    const source = event.source as Client | null;
    if (data?.type !== BYO_HOST || !source || typeof data.fingerprint !== 'string') {
        return;
    }
    const fingerprint = data.fingerprint;
    event.waitUntil((async () => {
        (await loadHosts()).set(source.id, fingerprint);
        await saveHosts();
        event.ports[0]?.postMessage({ clientId: source.id });
    })());
});

/** The hosting page (and its fingerprint) a request belongs to, if any. */
async function hostFor(clientId: string): Promise<{ id: string, fingerprint: string } | undefined> {
    if (!clientId) {
        return undefined;
    }
    const map = await loadHosts();
    const direct = map.get(clientId);
    if (direct !== undefined) {
        return { id: clientId, fingerprint: direct };
    }
    // A worker the hosting page started names the page in its script URL.
    const client = await self.clients.get(clientId);
    if (!client) {
        return undefined;
    }
    const hostId = new URL(client.url).searchParams.get(BYO_HOST_PARAM);
    const fingerprint = hostId ? map.get(hostId) : undefined;
    if (hostId && fingerprint !== undefined) {
        return { id: hostId, fingerprint };
    }
    if (client.type === 'window') {
        // A page that mounted nothing: the server's data.
        return undefined;
    }
    // Any other worker (a library's blob: worker) cannot say whose it is.
    // With one hosting page alive, it is that page's; that is every
    // single-tab session. (Two tabs on different data: docs/byo_data.md
    // known gaps.)
    let latest: { id: string, fingerprint: string } | undefined;
    for (const [id, hosted] of map) {
        if (await self.clients.get(id)) {
            latest = { id, fingerprint: hosted };
        }
    }
    return latest;
}

function isLocalRoute(pathname: string): boolean {
    return isGameDataRoute(pathname) || pathname === '/title_music.mp3'
        || pathname.startsWith(MOVIE_PATH_PREFIX);
}

/** Whether a local answer to `pathname` may be kept for this data set. */
function cacheable(pathname: string): boolean {
    // The raw music / movies are the player's files themselves (large,
    // and read straight from the folder); everything else is derived
    // from the data set and the build, which name the cache.
    return isGameDataRoute(pathname) && pathname !== batchPath;
}

async function forward(hostId: string, message: ByoRequestMessage): Promise<Response> {
    const host = await self.clients.get(hostId);
    if (!host) {
        return new Response('The page holding your EV Nova folder is gone; reload.',
            { status: 503 });
    }
    const answer = await new Promise<{ status: number, contentType: string, body: string | ArrayBuffer }>(
        (resolve, reject) => {
            const channel = new MessageChannel();
            const timer = setTimeout(() => reject(new Error('local data host timed out')),
                FORWARD_TIMEOUT_MS);
            channel.port1.onmessage = event => {
                clearTimeout(timer);
                resolve(event.data);
            };
            host.postMessage(message, [channel.port2]);
        });
    return new Response(answer.body, {
        status: answer.status,
        headers: { 'Content-Type': answer.contentType },
    });
}

/** The cache key of one batch entry: the GET URL of the same resource. */
function batchEntryKey(type: string, id: string): string {
    return new URL(`${dataPath}/${type}/${id}.json`, self.location.origin).href;
}

/**
 * The batch POST, answered per id: cached ids from the cache, the rest
 * forwarded as one smaller batch, whose found entries are cached under
 * the GET URL of the same resource (whose body is the same JSON).
 */
async function serveBatch(request: Request, hostId: string, cache: Cache): Promise<Response> {
    const body = await request.text();
    let wanted: { [type: string]: string[] };
    try {
        wanted = JSON.parse(body);
    } catch {
        return forward(hostId, { type: BYO_REQUEST, method: 'POST', pathname: batchPath, body });
    }
    const result: { [type: string]: { [id: string]: unknown } } = {};
    const missing: { [type: string]: string[] } = {};
    let anyMissing = false;
    for (const [type, ids] of Object.entries(wanted)) {
        result[type] = {};
        if (!Array.isArray(ids)) {
            continue;
        }
        for (const id of ids) {
            const hit = await cache.match(batchEntryKey(type, String(id)));
            if (hit) {
                result[type][id] = { data: await hit.json() };
            } else {
                (missing[type] ??= []).push(id);
                anyMissing = true;
            }
        }
    }
    if (anyMissing) {
        const response = await forward(hostId, {
            type: BYO_REQUEST, method: 'POST', pathname: batchPath,
            body: JSON.stringify(missing),
        });
        if (!response.ok) {
            return response;
        }
        const fetched = await response.json() as { [type: string]: { [id: string]: { data?: unknown } } };
        for (const [type, entries] of Object.entries(fetched)) {
            for (const [id, entry] of Object.entries(entries)) {
                (result[type] ??= {})[id] = entry;
                if (entry && 'data' in entry) {
                    await cache.put(batchEntryKey(type, id), new Response(
                        JSON.stringify(entry.data),
                        { headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
                }
            }
        }
    }
    return new Response(JSON.stringify(result),
        { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

async function serveLocal(request: Request, host: { id: string, fingerprint: string }):
    Promise<Response> {
    const url = new URL(request.url);
    const cache = await caches.open(DATA_CACHE_PREFIX + host.fingerprint);
    if (request.method === 'POST' && url.pathname === batchPath) {
        return serveBatch(request, host.id, cache);
    }
    const key = new Request(url.origin + url.pathname);
    if (request.method === 'GET' && cacheable(url.pathname)) {
        const hit = await cache.match(key);
        if (hit) {
            return hit;
        }
    }
    const response = await forward(host.id, {
        type: BYO_REQUEST, method: request.method, pathname: url.pathname,
        ...(request.method === 'POST' ? { body: await request.text() } : {}),
    });
    if (response.ok && request.method === 'GET' && cacheable(url.pathname)) {
        await cache.put(key, response.clone());
    }
    return response;
}

/** Network first, falling back to the shell cache (offline). */
async function serveShell(request: Request): Promise<Response> {
    const cache = await caches.open(SHELL_CACHE);
    try {
        const response = await fetch(request);
        if (response.ok && request.method === 'GET') {
            const url = new URL(request.url);
            const key = request.mode === 'navigate' ? '/' : url.pathname;
            if (request.mode === 'navigate' || NOVA_SHELL_FILES.includes(url.pathname)
                || SHELL_FILES_ON_USE.includes(url.pathname)) {
                await cache.put(key, response.clone());
            }
        }
        return response;
    } catch (e) {
        const url = new URL(request.url);
        const hit = request.mode === 'navigate'
            ? await cache.match('/')
            : await cache.match(url.pathname, { ignoreSearch: true });
        if (hit) {
            return keptAnswer(hit);
        }
        throw e;
    }
}

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) {
        return;
    }
    if (isLocalRoute(url.pathname)) {
        event.respondWith((async () => {
            const host = await hostFor(event.clientId || event.resultingClientId);
            return host ? serveLocal(request, host) : fetch(request);
        })());
        return;
    }
    if (request.method !== 'GET') {
        return;
    }
    if (request.mode === 'navigate' || NOVA_SHELL_FILES.includes(url.pathname)
        || SHELL_FILES_ON_USE.includes(url.pathname)) {
        event.respondWith(serveShell(request));
    }
});
