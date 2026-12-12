import {
    isWireSendPolicy, WireSendPolicy, wireSendPolicyFor,
} from '../communication/wire_send_policy.js';

/**
 * Server-decided configuration the browser client reads at startup.
 *
 * WHY THE PAGE, AND NOT THE BUNDLE OR THE SOCKET
 * ----------------------------------------------
 * The bundle's own `process.env.NODE_ENV` is fixed at build time
 * (esbuild.config.js), so a setting baked there could only follow the
 * server's mode by rebuilding — and a rebuild the server did not share
 * would leave the two ends disagreeing. A first socket message would
 * arrive AFTER the client's first sends (they are queued until the socket
 * opens, then flushed) and would change the wire schema for every peer.
 * The page is read before the bundle runs a line, is served by the same
 * process that will answer the socket, and needs no new wire shape: the
 * server injects one `<meta>` per setting into index.html
 * (server/setup_routes.ts) and the bundle reads it (browser.ts). So ONE
 * command — `npm run start:prod` — switches both ends: the wire send
 * policy, and whether the client collects performance stats at all (a
 * production server takes none, so even a development bundle it serves
 * never starts the sampler), and whether the page offers the
 * bring-your-own-files features (read by the boot bundle, client/byo/
 * boot.ts, before it registers a service worker or reads a remembered
 * folder).
 *
 * Pure and dependency-free, like version_handshake.ts: the server and the
 * bundle share it, and the specs exercise it without express or a DOM.
 */
export interface ClientConfig {
    /** What a sender does with a message the wire cannot carry. */
    readonly wireSendPolicy: WireSendPolicy;
    /**
     * Whether this server takes performance stats (docs/perf_stats.md).
     * False on a production server, which mounts no `/perf_stats` route:
     * its clients then never start the sampler and never show the
     * "Send performance stats" preference.
     */
    readonly perfStats: boolean;
    /**
     * Whether this server offers the bring-your-own-files features
     * (docs/byo_data.md "The byo flag"): the service worker and the
     * installable app, the title's "Use your own EV Nova files…" buttons,
     * and a folder remembered from an earlier visit. Off on a production
     * server (novajs.net) unless it opts in, so the public site behaves
     * as it did before them; see `byoFor`.
     */
    readonly byo: boolean;
}

/** `<meta name="...">` carrying the wire send policy. */
export const WIRE_SEND_POLICY_META = 'nova-wire-send-policy';

/** `<meta name="...">` carrying `perfStats`, as `on` or `off`. */
export const PERF_STATS_META = 'nova-perf-stats';

/** `<meta name="...">` carrying `byo`, as `on` or `off`. */
export const BYO_META = 'nova-byo';

/**
 * The installable app's `<head>` tags (docs/byo_data.md "Offline and the
 * installable app"), injected only when `byo` is on: a page that does not
 * advertise a manifest offers no install prompt, so nobody installs an
 * app that would then need its own files to run offline.
 */
export const BYO_HEAD_TAGS: readonly string[] = [
    '<link rel="manifest" href="/manifest.webmanifest">',
    '<link rel="icon" href="/icons/icon-192.png">',
    '<meta name="theme-color" content="#000000">',
];

/**
 * Whether `NODE_ENV=<nodeEnv>` collects performance stats: every
 * development server does, a production one (`npm run start:prod`, the
 * novajs.net image) never does (Matthew 2026-11-28: nothing read them).
 */
export function perfStatsFor(nodeEnv: string | undefined): boolean {
    return nodeEnv !== 'production';
}

/**
 * This bundle's own `perfStatsFor(NODE_ENV)`, for a page that carries no
 * config. A host with no `process` counts as development, like
 * wire_send_policy.ts's default.
 */
export function defaultPerfStats(): boolean {
    let nodeEnv: string | undefined;
    try {
        // esbuild substitutes the literal in the browser bundles.
        nodeEnv = process.env.NODE_ENV;
    } catch {
        nodeEnv = undefined;
    }
    return perfStatsFor(nodeEnv);
}

/** The environment variables `byoFor` reads (a subset of process.env). */
export interface ByoEnv {
    readonly NODE_ENV?: string;
    readonly NOVA_BYO?: string;
    readonly NOVA_BYO_ONLY?: string;
}

/** '1'/'true' -> true, '0'/'false' -> false, anything else -> undefined. */
function envSwitch(value: string | undefined): boolean | undefined {
    switch (value?.trim().toLowerCase()) {
        case '1': case 'true': return true;
        case '0': case 'false': return false;
        default: return undefined;
    }
}

/**
 * Whether a server with environment `env` offers the bring-your-own-files
 * features (Matthew 2026-12-12: off on novajs.net for now, on for
 * `npm run dev`). In order:
 *
 *   NOVA_BYO_ONLY=1   on: a server with no game data cannot be played
 *                     without the player's own files;
 *   NOVA_BYO=1 / =0   on / off, whatever the mode (turns it on for a
 *                     production server without a code change, or off on
 *                     a development one to see what production serves);
 *   otherwise         on unless NODE_ENV=production (`npm run dev`,
 *                     `npm start` on; `npm run start:prod` and the
 *                     novajs.net image, docker/Dockerfile, off).
 */
export function byoFor(env: ByoEnv): boolean {
    if (envSwitch(env.NOVA_BYO_ONLY) === true) {
        return true;
    }
    return envSwitch(env.NOVA_BYO) ?? env.NODE_ENV !== 'production';
}

/**
 * This bundle's own `byoFor({NODE_ENV})`, for a page that carries no
 * config: on in a development bundle, off in a production one. The
 * installed app does not depend on it — its offline page is the server's
 * own page, cached by the service worker with the server's config in it —
 * so a production bundle on a page with no config (an older server, a
 * static host) keeps the features off rather than start a service worker
 * nobody announced.
 */
export function defaultByo(): boolean {
    let nodeEnv: string | undefined;
    try {
        // esbuild substitutes the literal in the browser bundles.
        nodeEnv = process.env.NODE_ENV;
    } catch {
        nodeEnv = undefined;
    }
    return byoFor({ NODE_ENV: nodeEnv });
}

/**
 * The config a server running with environment `env` announces (only
 * NODE_ENV and the NOVA_BYO switches are read; a bare `NODE_ENV` string
 * is the same as `{NODE_ENV}`).
 */
export function clientConfigFor(env: ByoEnv | string | undefined): ClientConfig {
    const vars: ByoEnv = typeof env === 'object' ? env : { NODE_ENV: env };
    return {
        wireSendPolicy: wireSendPolicyFor(vars.NODE_ENV),
        perfStats: perfStatsFor(vars.NODE_ENV),
        byo: byoFor(vars),
    };
}

const HEAD_OPEN = /<head(\s[^>]*)?>/i;

function metaTag(name: string, content: string): string {
    return `<meta name="${name}" content="${content}">`;
}

/**
 * `html` with `config` injected as `<meta>` tags at the top of `<head>`
 * — before any script, so the bundle can read them synchronously — and,
 * when `byo` is on, the installable app's tags (BYO_HEAD_TAGS).
 * Throws on a page with no `<head>`: a silently unconfigured client
 * would fall back to its bundle's policy and the mismatch would be
 * invisible.
 */
export function injectClientConfig(html: string, config: ClientConfig): string {
    const head = HEAD_OPEN.exec(html);
    if (!head) {
        throw new Error('injectClientConfig: the page has no <head> to carry the config');
    }
    const tags = [
        metaTag(WIRE_SEND_POLICY_META, config.wireSendPolicy),
        metaTag(PERF_STATS_META, config.perfStats ? 'on' : 'off'),
        metaTag(BYO_META, config.byo ? 'on' : 'off'),
        ...(config.byo ? BYO_HEAD_TAGS : []),
    ].join('\n  ');
    const at = head.index + head[0].length;
    return `${html.slice(0, at)}\n  ${tags}${html.slice(at)}`;
}

/** The subset of `Document` `readClientConfig` uses. */
export interface ConfigDocument {
    querySelector(selectors: string): { getAttribute(name: string): string | null } | null;
}

/**
 * The config the served page carries, or undefined when the page has
 * none (a page from a server that predates it, or a static host) — the
 * caller then falls back to its bundle's own defaults. A value the
 * bundle does not recognize is treated as absent, not as an error: a
 * newer server's setting must not take an older bundle down. All or
 * nothing: a page missing any setting is read as carrying none, so the
 * bundle never mixes the server's mode with its own.
 */
export function readClientConfig(document: ConfigDocument | undefined): ClientConfig | undefined {
    const read = (name: string) => document?.querySelector(`meta[name="${name}"]`)
        ?.getAttribute('content');
    const wireSendPolicy = read(WIRE_SEND_POLICY_META);
    const perfStats = read(PERF_STATS_META);
    const byo = read(BYO_META);
    if (!isWireSendPolicy(wireSendPolicy)
        || (perfStats !== 'on' && perfStats !== 'off')
        || (byo !== 'on' && byo !== 'off')) {
        return undefined;
    }
    return { wireSendPolicy, perfStats: perfStats === 'on', byo: byo === 'on' };
}
