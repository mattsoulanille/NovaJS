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
 * never starts the sampler).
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
}

/** `<meta name="...">` carrying the wire send policy. */
export const WIRE_SEND_POLICY_META = 'nova-wire-send-policy';

/** `<meta name="...">` carrying `perfStats`, as `on` or `off`. */
export const PERF_STATS_META = 'nova-perf-stats';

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

/** The config a server running under `NODE_ENV=<nodeEnv>` announces. */
export function clientConfigFor(nodeEnv: string | undefined): ClientConfig {
    return {
        wireSendPolicy: wireSendPolicyFor(nodeEnv),
        perfStats: perfStatsFor(nodeEnv),
    };
}

const HEAD_OPEN = /<head(\s[^>]*)?>/i;

function metaTag(name: string, content: string): string {
    return `<meta name="${name}" content="${content}">`;
}

/**
 * `html` with `config` injected as `<meta>` tags at the top of `<head>`
 * — before any script, so the bundle can read them synchronously.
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
    if (!isWireSendPolicy(wireSendPolicy)
        || (perfStats !== 'on' && perfStats !== 'off')) {
        return undefined;
    }
    return { wireSendPolicy, perfStats: perfStats === 'on' };
}
