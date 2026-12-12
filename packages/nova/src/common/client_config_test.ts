import 'jasmine';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
    BYO_HEAD_TAGS, BYO_META, byoFor, ClientConfig, clientConfigFor, ConfigDocument,
    defaultByo, injectClientConfig, PERF_STATS_META, perfStatsFor, readClientConfig,
    WIRE_SEND_POLICY_META,
} from './client_config.js';

const PAGE = `<!DOCTYPE HTML>
<html>
<head>
  <title>Nova</title>
  <meta name="viewport" content="width=device-width">
</head>
<body>
  <script type="application/javascript" src="browser_bundle.js"></script>
</body>
</html>
`;

/** The one query the reader makes, answered from the injected page. */
function documentOf(html: string): ConfigDocument {
    return {
        querySelector(selectors: string) {
            const name = /meta\[name="([^"]+)"\]/.exec(selectors)?.[1];
            const content = name === undefined ? undefined
                : new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html)?.[1];
            return content === undefined ? null
                : { getAttribute: (attribute: string) => attribute === 'content' ? content : null };
        },
    };
}

/**
 * How the server's runtime mode reaches the bundle: injected into the
 * page it serves, read before the socket opens. The specs here are the
 * pure halves; setup_routes_test.ts proves the served page carries it.
 */
describe('client config', () => {
    it('injects the wire send policy, perf stats and byo as <meta>s at the top of <head>', () => {
        const html = injectClientConfig(PAGE,
            { wireSendPolicy: 'recover', perfStats: false, byo: false });
        const meta = `<meta name="${WIRE_SEND_POLICY_META}" content="recover">`;
        const perf = `<meta name="${PERF_STATS_META}" content="off">`;
        const byo = `<meta name="${BYO_META}" content="off">`;
        for (const tag of [meta, perf, byo]) {
            expect(html).toContain(tag);
            // Before anything else in <head>, and before the bundle's script.
            expect(html.indexOf(tag)).toBeGreaterThan(html.indexOf('<head>'));
            expect(html.indexOf(tag)).toBeLessThan(html.indexOf('<title>'));
            expect(html.indexOf(tag)).toBeLessThan(html.indexOf('<script'));
        }
        // The rest of the page is untouched: no manifest, so no install prompt.
        expect(html.replace(`\n  ${meta}\n  ${perf}\n  ${byo}`, '')).toBe(PAGE);
        expect(html).not.toContain('manifest');
    });

    it('advertises the installable app only when byo is on', () => {
        const html = injectClientConfig(PAGE,
            { wireSendPolicy: 'strict', perfStats: true, byo: true });
        expect(html).toContain(`<meta name="${BYO_META}" content="on">`);
        expect(BYO_HEAD_TAGS).toContain('<link rel="manifest" href="/manifest.webmanifest">');
        for (const tag of BYO_HEAD_TAGS) {
            expect(html).toContain(tag);
            expect(html.indexOf(tag)).toBeLessThan(html.indexOf('<script'));
        }
    });

    it('refuses a page with no <head> rather than serving it unconfigured', () => {
        expect(() => injectClientConfig('<html><body></body></html>',
            { wireSendPolicy: 'strict', perfStats: true, byo: true }))
            .toThrowError(/no <head>/);
    });

    it('reads back what was injected', () => {
        for (const wireSendPolicy of ['strict', 'recover'] as const) {
            for (const perfStats of [true, false]) {
                for (const byo of [true, false]) {
                    const config: ClientConfig = { wireSendPolicy, perfStats, byo };
                    expect(readClientConfig(documentOf(injectClientConfig(PAGE, config))))
                        .toEqual(config);
                }
            }
        }
    });

    it('takes performance stats in development only', () => {
        expect(perfStatsFor('production')).toBeFalse();
        for (const nodeEnv of [undefined, '', 'development', 'test']) {
            expect(perfStatsFor(nodeEnv)).toBeTrue();
        }
        expect(clientConfigFor('production'))
            .toEqual({ wireSendPolicy: 'recover', perfStats: false, byo: false });
        expect(clientConfigFor(undefined))
            .toEqual({ wireSendPolicy: 'strict', perfStats: true, byo: true });
    });

    it('offers the bring-your-own-files features on development servers only, '
        + 'unless NOVA_BYO or NOVA_BYO_ONLY says otherwise', () => {
        // [NODE_ENV, NOVA_BYO, NOVA_BYO_ONLY] -> byo
        const cases: [string | undefined, string | undefined, string | undefined, boolean][] = [
            // npm run dev / npm start: on.
            [undefined, undefined, undefined, true],
            ['development', undefined, undefined, true],
            ['', undefined, undefined, true],
            // novajs.net (docker/Dockerfile) and npm run start:prod: off.
            ['production', undefined, undefined, false],
            ['production', '', undefined, false],
            ['production', 'maybe', undefined, false],
            // NOVA_BYO=1 turns a production server on...
            ['production', '1', undefined, true],
            ['production', 'true', undefined, true],
            ['production', ' TRUE ', undefined, true],
            // ...and NOVA_BYO=0 a development one off.
            [undefined, '0', undefined, false],
            ['development', 'false', undefined, false],
            // A server with no data needs it: NOVA_BYO_ONLY wins over everything.
            ['production', undefined, '1', true],
            ['production', undefined, 'true', true],
            ['production', '0', '1', true],
            [undefined, '0', '1', true],
            // NOVA_BYO_ONLY=0 is just "not byo-only".
            ['production', undefined, '0', false],
            [undefined, undefined, '0', true],
        ];
        for (const [NODE_ENV, NOVA_BYO, NOVA_BYO_ONLY, expected] of cases) {
            const env = { NODE_ENV, NOVA_BYO, NOVA_BYO_ONLY };
            expect(byoFor(env)).withContext(JSON.stringify(env)).toBe(expected);
            const config = clientConfigFor(env);
            expect(config.byo).withContext(JSON.stringify(env)).toBe(expected);
            // The other settings follow NODE_ENV alone.
            expect(config.perfStats).toBe(perfStatsFor(NODE_ENV));
            expect(config).toEqual({ ...clientConfigFor(NODE_ENV), byo: expected });
        }
    });

    it('defaults byo, on a page with no config, to this bundle\'s NODE_ENV', () => {
        // Specs run under node with NODE_ENV unset (or 'test'): a development bundle.
        expect(defaultByo()).toBe(byoFor({ NODE_ENV: process.env.NODE_ENV }));
    });

    it('reads a page missing any setting as carrying none', () => {
        const wireOnly = PAGE.replace('<head>',
            `<head>\n  <meta name="${WIRE_SEND_POLICY_META}" content="recover">`);
        expect(readClientConfig(documentOf(wireOnly))).toBeUndefined();
        const config: ClientConfig = { wireSendPolicy: 'recover', perfStats: false, byo: true };
        const badPerf = injectClientConfig(PAGE, config)
            .replace('content="off"', 'content="maybe"');
        expect(readClientConfig(documentOf(badPerf))).toBeUndefined();
        // A page from a server that predates the byo flag: none, so the
        // bundle's own defaults decide all three.
        const noByo = injectClientConfig(PAGE, config)
            .replace(`\n  <meta name="${BYO_META}" content="on">`, '');
        expect(noByo).not.toContain(BYO_META);
        expect(readClientConfig(documentOf(noByo))).toBeUndefined();
        const badByo = injectClientConfig(PAGE, config)
            .replace(`name="${BYO_META}" content="on"`, `name="${BYO_META}" content="yes"`);
        expect(readClientConfig(documentOf(badByo))).toBeUndefined();
    });

    it('is undefined on a page that carries no config', () => {
        expect(readClientConfig(documentOf(PAGE))).toBeUndefined();
        expect(readClientConfig(undefined)).toBeUndefined();
    });

    it('treats a policy this bundle does not know as absent', () => {
        const html = PAGE.replace('<head>',
            `<head>\n  <meta name="${WIRE_SEND_POLICY_META}" content="lenient">`
            + `\n  <meta name="${PERF_STATS_META}" content="on">`
            + `\n  <meta name="${BYO_META}" content="on">`);
        expect(readClientConfig(documentOf(html))).toBeUndefined();
    });
});

/**
 * The real index.html (src/index.html): which bundle starts the page, as
 * the server's injected config says. Its inline loader runs here against
 * a fake document built from the injected page.
 */
describe('index.html under the byo flag', () => {
    // dist/src/common/ -> src/index.html
    const indexPath = path.join(path.dirname(fileURLToPath(import.meta.url)),
        '../../../src/index.html');
    const index = fs.readFileSync(indexPath, 'utf8');

    /** The bundle the page's inline loader starts. */
    function startedBundle(html: string): string[] {
        const inline = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
            .map(m => m[1]).filter(code => code.trim().length > 0);
        expect(inline.length).toBe(1);
        const appended: string[] = [];
        const document = {
            ...documentOf(html),
            createElement: () => ({ src: '' }),
            body: { appendChild: (script: { src: string }) => appended.push(script.src) },
        };
        new Function('document', inline[0])(document);
        return appended;
    }

    it('advertises no manifest of its own: only the server injects it', () => {
        expect(index).not.toContain('rel="manifest"');
        expect(index).toContain(`meta[name="${BYO_META}"]`);
    });

    it('starts the game bundle directly when the server says byo is off', () => {
        const html = injectClientConfig(index,
            { wireSendPolicy: 'recover', perfStats: false, byo: false });
        expect(startedBundle(html)).toEqual(['/browser_bundle.js']);
        expect(html).not.toContain('rel="manifest"');
    });

    it('starts the boot bundle when byo is on, or on a page with no config', () => {
        const html = injectClientConfig(index,
            { wireSendPolicy: 'strict', perfStats: true, byo: true });
        expect(startedBundle(html)).toEqual(['/boot_bundle.js']);
        expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
        expect(startedBundle(index)).toEqual(['/boot_bundle.js']);
    });
});
