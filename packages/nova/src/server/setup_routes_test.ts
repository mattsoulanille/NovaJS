import 'jasmine';
import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import {
    BYO_META, injectClientConfig, PERF_STATS_META, WIRE_SEND_POLICY_META,
} from '../common/client_config.js';
import { Gettable } from 'novadatainterface/gettable';
import { GameDataInterface } from 'novadatainterface/game_data_interface';
import { NovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { BoundedPayloadCache, chooseEncoding, CompressedPayload } from './http_compression.js';
import { resolveBatch, BatchResponse, setupRoutes, isValidResourceId } from './setup_routes.js';
import type { DataFingerprintJson } from '../common/game_data_routes.js';

// A minimal GameDataInterface whose gettables are backed by the maps
// passed in. A `null` value for an id means "throw when fetched"; an id
// absent from the table rejects with NovaIDNotFoundError, as the
// aggregator does for an id no data source defines.
function makeGameData(tables: {
    [dataType: string]: { [id: string]: unknown | null };
}): GameDataInterface {
    const data: Record<string, Gettable<unknown>> = {};
    for (const [type, entries] of Object.entries(tables)) {
        data[type] = new Gettable<unknown>(async (id: string) => {
            if (!(id in entries)) {
                throw new NovaIDNotFoundError(`No ${type} with id ${id}`);
            }
            const val = entries[id];
            if (val === null) {
                throw new Error(`Boom loading ${type}:${id}`);
            }
            return val;
        });
    }
    return {
        data: data as unknown as GameDataInterface['data'],
        ids: Promise.resolve({} as GameDataInterface['ids'] extends Promise<infer I> ? I : never),
    } as GameDataInterface;
}

function entry(resp: BatchResponse, type: string, id: string) {
    return resp[type][id];
}

describe('isValidResourceId', () => {
    it('admits real namespaced and built-in ids', () => {
        for (const id of [
            'nova:128', 'cargo:3', 'nova:8500',
            'Starbridge Bay:500', 'Star Wars Mod:1000',
            'extra-outfits:200', 'HypergatePassv1.0:128',
            'planetNeutral', 'targetDisabled', 'civilian', 'planetCorners',
        ]) {
            expect(isValidResourceId(id)).withContext(id).toBe(true);
        }
    });

    it('rejects traversal ids and path separators', () => {
        // Express percent-decodes %2F to '/' before the handler sees the
        // param, so the predicate only ever meets the decoded (slash) form.
        for (const id of [
            '../../package', '../../../etc/passwd', '..',
            'a/b', 'a\\b', '/etc/passwd', 'x\0y', '',
        ]) {
            expect(isValidResourceId(id)).withContext(JSON.stringify(id)).toBe(false);
        }
    });

    it('rejects non-string inputs', () => {
        for (const id of [undefined, null, 42, {}, []]) {
            expect(isValidResourceId(id)).toBe(false);
        }
    });
});

describe('resolveBatch', () => {
    it('resolves multiple ids across multiple types in one call', async () => {
        const gameData = makeGameData({
            Ship: { 'a': { name: 'ShipA' }, 'b': { name: 'ShipB' } },
            Outfit: { 'x': { name: 'OutfitX' } },
        });

        const resp = await resolveBatch(gameData, {
            Ship: ['a', 'b'],
            Outfit: ['x'],
        });

        expect(entry(resp, 'Ship', 'a')).toEqual({ data: { name: 'ShipA' } });
        expect(entry(resp, 'Ship', 'b')).toEqual({ data: { name: 'ShipB' } });
        expect(entry(resp, 'Outfit', 'x')).toEqual({ data: { name: 'OutfitX' } });
    });

    it('reports a missing id as an error without failing the batch', async () => {
        const gameData = makeGameData({
            Ship: { 'present': { name: 'Here' } },
        });

        const resp = await resolveBatch(gameData, {
            Ship: ['present', 'absent'],
        });

        expect(entry(resp, 'Ship', 'present')).toEqual({ data: { name: 'Here' } });
        const absent = entry(resp, 'Ship', 'absent');
        expect('error' in absent).toBe(true);
        if ('error' in absent) {
            expect(absent.error).toContain('absent');
            // The per-id 404: lets the client cache the miss.
            expect(absent.notFound).toBe(true);
        }
    });

    it('does not mark a per-id load failure as not-found', async () => {
        const gameData = makeGameData({ Ship: { 'boom': null } });
        const resp = await resolveBatch(gameData, { Ship: ['boom'] });
        const boom = entry(resp, 'Ship', 'boom');
        expect('error' in boom && boom.notFound).toBeUndefined();
    });

    it('reports a per-id load failure as an error without failing siblings', async () => {
        const gameData = makeGameData({
            Ship: { 'ok': { name: 'Ok' }, 'boom': null },
        });

        const resp = await resolveBatch(gameData, {
            Ship: ['ok', 'boom'],
        });

        expect(entry(resp, 'Ship', 'ok')).toEqual({ data: { name: 'Ok' } });
        const boom = entry(resp, 'Ship', 'boom');
        expect('error' in boom).toBe(true);
    });

    it('marks every id of an unknown data type as an error', async () => {
        const gameData = makeGameData({ Ship: { 'a': {} } });

        const resp = await resolveBatch(gameData, {
            Nonsense: ['one', 'two'],
        });

        for (const id of ['one', 'two']) {
            const e = entry(resp, 'Nonsense', id);
            expect('error' in e).toBe(true);
            if ('error' in e) {
                expect(e.error).toContain('Unknown data type');
            }
        }
    });

    it('rejects binary (ArrayBuffer) results as errors', async () => {
        const gameData = makeGameData({
            SpriteSheetImage: { 'img': new ArrayBuffer(8) },
        });

        const resp = await resolveBatch(gameData, {
            SpriteSheetImage: ['img'],
        });

        const e = entry(resp, 'SpriteSheetImage', 'img');
        expect('error' in e).toBe(true);
        if ('error' in e) {
            expect(e.error).toContain('Binary');
        }
    });

    it('handles an empty id list for a type', async () => {
        const gameData = makeGameData({ Ship: { 'a': {} } });
        const resp = await resolveBatch(gameData, { Ship: [] });
        expect(resp.Ship).toEqual({});
    });

    it('isolates errors between types in the same batch', async () => {
        const gameData = makeGameData({
            Ship: { 'good': { ok: true } },
            Outfit: {},
        });

        const resp = await resolveBatch(gameData, {
            Ship: ['good'],
            Outfit: ['missing'],
            Bogus: ['z'],
        });

        expect(entry(resp, 'Ship', 'good')).toEqual({ data: { ok: true } });
        expect('error' in entry(resp, 'Outfit', 'missing')).toBe(true);
        expect('error' in entry(resp, 'Bogus', 'z')).toBe(true);
    });

    it('rejects a traversal id as a per-id error without touching the filesystem', async () => {
        // A null value means "throw if fetched", so a per-id error entry
        // whose message is our validation message (not the gettable's
        // throw) proves the id never reached the data layer.
        const gameData = makeGameData({
            Ship: { 'present': { name: 'Here' } },
        });

        const resp = await resolveBatch(gameData, {
            Ship: ['present', '../../package'],
        });

        expect(entry(resp, 'Ship', 'present')).toEqual({ data: { name: 'Here' } });
        const bad = entry(resp, 'Ship', '../../package');
        expect('error' in bad).toBe(true);
        if ('error' in bad) {
            expect(bad.error).toContain('Invalid id');
        }
    });

    it('reports inherited object keys (constructor) as unknown types', async () => {
        const gameData = makeGameData({ Ship: { 'a': {} } });

        const resp = await resolveBatch(gameData, {
            constructor: ['x'],
        });

        const e = entry(resp, 'constructor', 'x');
        expect('error' in e).toBe(true);
        if ('error' in e) {
            expect(e.error).toContain('Unknown data type');
        }
    });
});

describe('GameDataServer request routes', () => {
    let server: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
        const gameData = makeGameData({
            Ship: { 'a': { name: 'ShipA' }, 'boom': null },
        });
        // The ids promise rejects to prove the ids route can't leak an
        // unhandled rejection (which kills the process on modern Node).
        const rejectingIds = Promise.reject(new Error('ids boom'));
        rejectingIds.catch(() => { });  // Mark handled at creation.
        (gameData as { ids: unknown }).ids = rejectingIds;

        const app = express();
        setupRoutes(
            gameData, app,
            '/nonexistent/html', '/nonexistent/bundle',
            '/nonexistent/bundle.map', '/nonexistent/worker',
            '/nonexistent/worker.map', '/nonexistent/settings',
            { wireSendPolicy: 'strict', perfStats: true, byo: true });

        server = await new Promise<http.Server>(resolve => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        const address = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
        server.closeAllConnections?.();
        await new Promise<void>((resolve, reject) =>
            server.close(err => err ? reject(err) : resolve()));
    });

    it('serves known data', async () => {
        const resp = await fetch(`${baseUrl}/gameData/data/Ship/a`);
        expect(resp.status).toBe(200);
        expect(await resp.json()).toEqual({ name: 'ShipA' });
    });

    it('400s path-traversal ids on the GET route without leaking files', async () => {
        // Both the percent-encoded and the literal traversal vectors that
        // were confirmed to leak packages/nova/package.json must now be
        // rejected before reaching the filesystem.
        for (const vector of [
            '/gameData/data/Ship/..%2F..%2Fpackage.json',
            '/gameData/data/Ship/..%2F..%2Fpackage',
        ]) {
            const resp = await fetch(`${baseUrl}${vector}`);
            expect(resp.status).withContext(vector).toBe(400);
            const text = await resp.text();
            expect(text).not.toContain('"dependencies"');
            expect(text).not.toContain('"name"');
        }
    });

    it('400s a batch request that contains a traversal id without leaking files', async () => {
        const resp = await fetch(`${baseUrl}/gameData/data/batch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ Ship: ['../../package'] }),
        });
        expect(resp.status).toBe(400);
        const text = await resp.text();
        expect(text).not.toContain('"dependencies"');
    });

    it('404s inherited object keys instead of crashing the process', async () => {
        // Before validation with Object.hasOwn, 'constructor' passed the
        // truthy check, `.get` was undefined, and the resulting async
        // rejection escaped Express 4 — killing the whole process under
        // Node's default --unhandled-rejections=throw.
        const resp = await fetch(`${baseUrl}/gameData/data/constructor/x`);
        expect(resp.status).toBe(404);
        expect(await resp.text()).toContain('Unknown data type');
    });

    it('404s bogus data types', async () => {
        const resp = await fetch(`${baseUrl}/gameData/data/NotARealType/x`);
        expect(resp.status).toBe(404);
        expect(await resp.text()).toContain('Unknown data type');
    });

    it('500s when a gettable rejects instead of crashing the process', async () => {
        const resp = await fetch(`${baseUrl}/gameData/data/Ship/boom`);
        expect(resp.status).toBe(500);
    });

    it('404s an id no data source defines', async () => {
        // It used to be a 200 carrying a placeholder default object, so a
        // client could not tell "does not exist" from "exists".
        const resp = await fetch(`${baseUrl}/gameData/data/Ship/missing`);
        expect(resp.status).toBe(404);
        expect(await resp.text()).toContain('missing');
    });

    it('500s when the ids promise rejects', async () => {
        const resp = await fetch(`${baseUrl}/gameData/ids.json`);
        expect(resp.status).toBe(500);
    });

    it('400s a traversal system id on the system resources route', async () => {
        const resp = await fetch(
            `${baseUrl}/gameData/systemResources/..%2F..%2Fpackage.json`);
        expect(resp.status).toBe(400);
        expect(await resp.text()).not.toContain('"dependencies"');
    });

    it('500s the system resources route when the ids promise rejects', async () => {
        const resp = await fetch(`${baseUrl}/gameData/systemResources/nova%3A128.json`);
        expect(resp.status).toBe(500);
    });

    it('survives the error requests above and keeps serving', async () => {
        // Every error case in this suite ran before this spec touches
        // the server again; a still-working response proves no handler
        // let a rejection escape and take the process down.
        for (const path of [
            '/gameData/data/constructor/x',
            '/gameData/data/NotARealType/x',
            '/gameData/data/Ship/missing',
            '/gameData/ids.json',
        ]) {
            const errResp = await fetch(`${baseUrl}${path}`);
            expect(errResp.status).toBeGreaterThanOrEqual(400);
        }
        const resp = await fetch(`${baseUrl}/gameData/data/Ship/a`);
        expect(resp.status).toBe(200);
        expect(await resp.json()).toEqual({ name: 'ShipA' });
    });
});

/**
 * The served page carries the server's client config (#272): this is
 * how `npm run start:prod`'s policy reaches the bundle, which reads it
 * before opening its socket (common/client_config.ts).
 */
describe('GameDataServer index route', () => {
    let server: http.Server;
    let baseUrl: string;
    let htmlDir: string;
    const page = '<!DOCTYPE HTML>\n<html>\n<head>\n  <title>Nova</title>\n</head>\n'
        + '<body>\n  <script src="browser_bundle.js"></script>\n</body>\n</html>\n';

    beforeAll(async () => {
        htmlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-index-'));
        fs.writeFileSync(path.join(htmlDir, 'index.html'), page);
        const app = express();
        setupRoutes(
            makeGameData({}), app,
            path.join(htmlDir, 'index.html'), '/nonexistent/bundle',
            '/nonexistent/bundle.map', '/nonexistent/worker',
            '/nonexistent/worker.map', '/nonexistent/settings',
            { wireSendPolicy: 'recover', perfStats: false, byo: false });
        server = await new Promise<http.Server>(resolve => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        server.closeAllConnections?.();
        await new Promise<void>((resolve, reject) =>
            server.close(err => err ? reject(err) : resolve()));
        fs.rmSync(htmlDir, { recursive: true, force: true });
    });

    it('serves index.html with the client config injected, as html, uncached', async () => {
        const resp = await fetch(`${baseUrl}/`);
        expect(resp.status).toBe(200);
        expect(resp.headers.get('content-type')).toContain('text/html');
        expect(resp.headers.get('cache-control')).toContain('no-cache');
        const html = await resp.text();
        expect(html).toBe(injectClientConfig(page,
            { wireSendPolicy: 'recover', perfStats: false, byo: false }));
        expect(html).toContain(`<meta name="${WIRE_SEND_POLICY_META}" content="recover">`);
        expect(html).toContain(`<meta name="${PERF_STATS_META}" content="off">`);
        // A production server's page: byo off, so no installable app.
        expect(html).toContain(`<meta name="${BYO_META}" content="off">`);
        expect(html).not.toContain('rel="manifest"');
    });

    it('serves it for any unclaimed path, as before', async () => {
        const resp = await fetch(`${baseUrl}/some/deep/link?enter`);
        expect(resp.status).toBe(200);
        expect(await resp.text()).toContain(`<meta name="${WIRE_SEND_POLICY_META}"`);
    });

    it('404s when the page is missing', async () => {
        fs.rmSync(path.join(htmlDir, 'index.html'));
        try {
            const resp = await fetch(`${baseUrl}/`);
            expect(resp.status).toBe(404);
        } finally {
            fs.writeFileSync(path.join(htmlDir, 'index.html'), page);
        }
    });
});

function rawHttpRequest(
    url: string,
    options: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
    } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((resolve, reject) => {
        const req = http.request(url, {
            method: options.method ?? 'GET',
            headers: options.headers,
        }, res => {
            const chunks: Buffer[] = [];
            res.on('data', chunk => chunks.push(chunk as Buffer));
            res.on('end', () => resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks),
            }));
        });
        req.on('error', reject);
        if (options.body !== undefined) {
            req.write(options.body);
        }
        req.end();
    });
}

describe('HTTP compression and caching', () => {
    it('chooseEncoding negotiates br and gzip with q-values', () => {
        expect(chooseEncoding(undefined)).toBeUndefined();
        expect(chooseEncoding('identity')).toBeUndefined();
        expect(chooseEncoding('gzip, deflate, br')).toBe('br');
        expect(chooseEncoding('gzip, deflate')).toBe('gzip');
        expect(chooseEncoding('br;q=0.5, gzip;q=0.9')).toBe('gzip');
        expect(chooseEncoding('br;q=0, gzip;q=1')).toBe('gzip');
        expect(chooseEncoding('br;q=0, gzip;q=0')).toBeUndefined();
        expect(chooseEncoding('*')).toBe('br');
    });

    describe('GameDataServer compressed routes', () => {
        let server: http.Server;
        let baseUrl: string;
        let tmpDir: string;
        const bigPayload = {
            Ship: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
                `nova:${128 + i}`,
                { id: `nova:${128 + i}`, name: `Ship ${i}`, description: 'repeating data '.repeat(30) },
            ])),
        };
        const wavBytes = new Uint8Array(4096).fill(0x42).buffer;
        const pngBytes = new Uint8Array(4096).fill(0x89).buffer;
        const bundleSource = `console.log(${JSON.stringify('hello world '.repeat(200))});\n`;

        beforeAll(async () => {
            tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-compress-'));
            const htmlPath = path.join(tmpDir, 'index.html');
            const bundlePath = path.join(tmpDir, 'browser_bundle.js');
            const settingsDir = path.join(tmpDir, 'settings');
            fs.mkdirSync(settingsDir);
            fs.writeFileSync(htmlPath, '<!DOCTYPE html><html><head></head><body>'
                + 'hello '.repeat(100) + '</body></html>');
            fs.writeFileSync(bundlePath, bundleSource);
            fs.writeFileSync(path.join(settingsDir, 'controls.json'),
                JSON.stringify({ bindings: Array.from({ length: 30 }, (_, i) => `key_${i}`) }));

            const gameData = makeGameData({
                Ship: { 'big': bigPayload.Ship['nova:128'] },
                SoundFile: { 'laser': wavBytes },
                PictImage: { 'logo': pngBytes },
            });
            (gameData as { preloadData?: Promise<unknown> }).preloadData =
                Promise.resolve(bigPayload);
            (gameData as { ids: Promise<unknown> }).ids =
                Promise.resolve({ Ship: Object.keys(bigPayload.Ship) });

            const app = express();
            setupRoutes(
                gameData, app,
                htmlPath, bundlePath,
                path.join(tmpDir, 'browser_bundle.js.map'),
                path.join(tmpDir, 'worker.js'),
                path.join(tmpDir, 'worker.js.map'),
                settingsDir,
                { wireSendPolicy: 'strict', perfStats: false, byo: true },
            );
            server = await new Promise<http.Server>(resolve => {
                const s = app.listen(0, '127.0.0.1', () => resolve(s));
            });
            baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        });

        afterAll(async () => {
            server.closeAllConnections?.();
            await new Promise<void>((resolve, reject) =>
                server.close(err => err ? reject(err) : resolve()));
            fs.rmSync(tmpDir, { recursive: true, force: true });
        });

        it('serves /preloadData.json pre-compressed with br, gzip, Vary, Cache-Control, and 304 ETag', async () => {
            const brResp = await rawHttpRequest(`${baseUrl}/preloadData.json`, {
                headers: { 'Accept-Encoding': 'gzip, br' },
            });
            expect(brResp.status).toBe(200);
            expect(brResp.headers['content-encoding']).toBe('br');
            expect(brResp.headers['vary']).toContain('Accept-Encoding');
            expect(brResp.headers['content-type']).toContain('application/json');
            expect(brResp.headers['cache-control']).toBe('no-cache');
            expect(brResp.headers['etag']).toBeDefined();
            const rawJson = JSON.stringify(bigPayload);
            expect(brResp.body.length).toBeLessThan(rawJson.length / 4);
            expect(JSON.parse(zlib.brotliDecompressSync(brResp.body).toString('utf8')))
                .toEqual(bigPayload);

            // Revalidation with matching ETag returns 304 Not Modified.
            const notMod = await rawHttpRequest(`${baseUrl}/preloadData.json`, {
                headers: {
                    'Accept-Encoding': 'gzip, br',
                    'If-None-Match': String(brResp.headers['etag']),
                },
            });
            expect(notMod.status).toBe(304);
            expect(notMod.body.length).toBe(0);

            // Gzip fallback works too.
            const gzResp = await rawHttpRequest(`${baseUrl}/preloadData.json`, {
                headers: { 'Accept-Encoding': 'gzip' },
            });
            expect(gzResp.status).toBe(200);
            expect(gzResp.headers['content-encoding']).toBe('gzip');
            expect(JSON.parse(zlib.gunzipSync(gzResp.body).toString('utf8')))
                .toEqual(bigPayload);
        });

        it('compresses WAV sounds and skips compression on already-compressed PNG images', async () => {
            const wavResp = await rawHttpRequest(`${baseUrl}/gameData/data/SoundFile/laser.wav`, {
                headers: { 'Accept-Encoding': 'br, gzip' },
            });
            expect(wavResp.status).toBe(200);
            expect(wavResp.headers['content-type']).toBe('audio/wav');
            expect(wavResp.headers['content-encoding']).toBe('br');
            expect(wavResp.headers['vary']).toContain('Accept-Encoding');
            expect(wavResp.headers['cache-control']).toBe('no-cache');
            expect(wavResp.body.length).toBeLessThan(wavBytes.byteLength / 4);
            expect(zlib.brotliDecompressSync(wavResp.body).length).toBe(wavBytes.byteLength);

            const pngResp = await rawHttpRequest(`${baseUrl}/gameData/data/PictImage/logo.png`, {
                headers: { 'Accept-Encoding': 'br, gzip' },
            });
            expect(pngResp.status).toBe(200);
            expect(pngResp.headers['content-type']).toBe('image/png');
            expect(pngResp.headers['content-encoding']).toBeUndefined();
            expect(pngResp.headers['cache-control']).toBe('no-cache');
            expect(pngResp.body.length).toBe(pngBytes.byteLength);
            // Revalidated, not trusted for an hour: the same URL serves
            // new bytes after a deploy changes the parse.
            const pngAgain = await rawHttpRequest(`${baseUrl}/gameData/data/PictImage/logo.png`, {
                headers: { 'If-None-Match': String(pngResp.headers['etag']) },
            });
            expect(pngAgain.status).toBe(304);
        });

        it('serves JS bundles compressed with Cache-Control: no-cache and 304 support', async () => {
            const resp = await rawHttpRequest(`${baseUrl}/browser_bundle.js`, {
                headers: { 'Accept-Encoding': 'br, gzip' },
            });
            expect(resp.status).toBe(200);
            expect(resp.headers['content-type']).toContain('application/javascript');
            expect(resp.headers['cache-control']).toBe('no-cache');
            expect(resp.headers['content-encoding']).toBe('br');
            expect(resp.headers['vary']).toContain('Accept-Encoding');
            expect(zlib.brotliDecompressSync(resp.body).toString('utf8')).toBe(bundleSource);

            const revalidated = await rawHttpRequest(`${baseUrl}/browser_bundle.js`, {
                headers: {
                    'Accept-Encoding': 'br, gzip',
                    'If-None-Match': String(resp.headers['etag']),
                },
            });
            expect(revalidated.status).toBe(304);
        });

        it('compresses dynamic POST /gameData/data/batch JSON responses', async () => {
            const resp = await rawHttpRequest(`${baseUrl}/gameData/data/batch`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept-Encoding': 'gzip',
                },
                body: JSON.stringify({ Ship: ['big'] }),
            });
            expect(resp.status).toBe(200);
            expect(resp.headers['content-type']).toContain('application/json');
            expect(resp.headers['content-encoding']).toBe('gzip');
            expect(resp.headers['vary']).toContain('Accept-Encoding');
            const parsed = JSON.parse(zlib.gunzipSync(resp.body).toString('utf8'));
            expect(parsed.Ship.big.data).toEqual(bigPayload.Ship['nova:128']);
        });
    });
});

describe('GameDataServer bring-your-own-data routes', () => {
    // docs/byo_data.md: the installable app's files and the server's data
    // fingerprint follow the same revalidate-every-load policy as the
    // bundles and the data, so the service worker's network-first fetch
    // never keeps a stale copy.
    let server: http.Server;
    let baseUrl: string;
    let tmpDir: string;
    const serviceWorkerSource = `self.addEventListener('fetch', () => {});\n`.repeat(40);
    const fingerprint = {
        fingerprint: '0123456789abcdef0123456789abcdef',
        plugins: [{ prefix: 'nova', count: 1, digest: 'ab', types: [] }],
    };

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-byo-routes-'));
        const swPath = path.join(tmpDir, 'service_worker.js');
        const manifestPath = path.join(tmpDir, 'manifest.webmanifest');
        const iconPath = path.join(tmpDir, 'icon-192.png');
        fs.writeFileSync(swPath, serviceWorkerSource);
        fs.writeFileSync(manifestPath, JSON.stringify({ name: 'NovaJS', icons: [] }));
        fs.writeFileSync(iconPath, new Uint8Array(512).fill(0x89));
        const app = express();
        setupRoutes(
            makeGameData({}), app,
            '/nonexistent/html', '/nonexistent/bundle',
            '/nonexistent/bundle.map', '/nonexistent/worker',
            '/nonexistent/worker.map', '/nonexistent/settings',
            { wireSendPolicy: 'strict', perfStats: false, byo: true },
            Promise.resolve(fingerprint as unknown as DataFingerprintJson),
            {
                '/service_worker.js': swPath,
                '/manifest.webmanifest': manifestPath,
                '/icons/icon-192.png': iconPath,
                '/missing_bundle.js': path.join(tmpDir, 'missing_bundle.js'),
            });
        server = await new Promise<http.Server>(resolve => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        server.closeAllConnections?.();
        await new Promise<void>((resolve, reject) =>
            server.close(err => err ? reject(err) : resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('serves the app files compressed, no-cache, with 304 revalidation', async () => {
        const resp = await rawHttpRequest(`${baseUrl}/service_worker.js`, {
            headers: { 'Accept-Encoding': 'br, gzip' },
        });
        expect(resp.status).toBe(200);
        expect(resp.headers['content-type']).toContain('application/javascript');
        expect(resp.headers['cache-control']).toBe('no-cache');
        expect(resp.headers['content-encoding']).toBe('br');
        expect(zlib.brotliDecompressSync(resp.body).toString('utf8')).toBe(serviceWorkerSource);
        const again = await rawHttpRequest(`${baseUrl}/service_worker.js`, {
            headers: { 'Accept-Encoding': 'br, gzip', 'If-None-Match': String(resp.headers['etag']) },
        });
        expect(again.status).toBe(304);

        const manifest = await rawHttpRequest(`${baseUrl}/manifest.webmanifest`);
        expect(manifest.headers['content-type']).toContain('application/manifest+json');
        expect(manifest.headers['cache-control']).toBe('no-cache');
        expect(JSON.parse(manifest.body.toString('utf8')).name).toBe('NovaJS');

        const icon = await rawHttpRequest(`${baseUrl}/icons/icon-192.png`, {
            headers: { 'Accept-Encoding': 'br, gzip' },
        });
        expect(icon.headers['content-type']).toBe('image/png');
        expect(icon.headers['content-encoding']).toBeUndefined();
        expect(icon.body.length).toBe(512);
    });

    it('404s an app file that was not built', async () => {
        const resp = await rawHttpRequest(`${baseUrl}/missing_bundle.js`);
        expect(resp.status).toBe(404);
    });

    it('serves the data fingerprint no-cache with 304 revalidation', async () => {
        const resp = await rawHttpRequest(`${baseUrl}/gameData/dataFingerprint.json`);
        expect(resp.status).toBe(200);
        expect(resp.headers['content-type']).toContain('application/json');
        expect(resp.headers['cache-control']).toBe('no-cache');
        expect(JSON.parse(resp.body.toString('utf8'))).toEqual(fingerprint);
        const again = await rawHttpRequest(`${baseUrl}/gameData/dataFingerprint.json`, {
            headers: { 'If-None-Match': String(resp.headers['etag']) },
        });
        expect(again.status).toBe(304);
    });
});

describe('BoundedPayloadCache', () => {
    const req = { headers: { 'accept-encoding': 'br' } } as express.Request;
    const res = { setHeader() {}, status() { return this; }, end() {} } as unknown as express.Response;

    it('evicts on first compression even if the payload is never read again', async () => {
        const cache = new BoundedPayloadCache(4096);
        const payload = new CompressedPayload(Buffer.alloc(4096), 'audio/wav');
        cache.set('a', payload);
        await cache.send('a', payload, req, res, 'no-cache');
        expect(payload.cachedBytes).toBeGreaterThan(4096);
        expect(cache.get('a')).toBeUndefined();
    });

    it('charges compressed bytes before a subsequent insertion', async () => {
        const cache = new BoundedPayloadCache(4096 + 2);
        const payload = new CompressedPayload(Buffer.alloc(4096), 'audio/wav');
        cache.set('a', payload);
        await cache.send('a', payload, req, res, 'no-cache');
        const next = CompressedPayload.fromJson({});
        cache.set('b', next);
        expect(cache.get('b')).toBe(next);
        expect(cache.get('a')).toBeUndefined();
    });

    it('does not resurrect a replaced entry after compression', async () => {
        const cache = new BoundedPayloadCache(4096);
        const payload = new CompressedPayload(Buffer.alloc(4096), 'audio/wav');
        cache.set('a', payload);
        const sent = cache.send('a', payload, req, res, 'no-cache');
        const next = CompressedPayload.fromJson({});
        cache.set('a', next);
        await sent;
        expect(cache.get('a')).toBe(next);
    });
});

describe('CompressedPayload.prepare', () => {
    it('compresses off the event loop once, then serves the cached buffer', async () => {
        const raw = Buffer.from(JSON.stringify(
            Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `ship ${i % 7}` }))));
        const payload = new CompressedPayload(raw, 'application/json; charset=utf-8');
        // Concurrent first requests share one compression.
        await Promise.all([payload.prepare('br'), payload.prepare('br'),
            payload.prepare('gzip')]);
        const br = payload.getEncoded('br')!;
        expect(payload.getEncoded('br')).toBe(br);
        expect(zlib.brotliDecompressSync(br)).toEqual(raw);
        expect(zlib.gunzipSync(payload.getEncoded('gzip')!)).toEqual(raw);
        expect(payload.cachedBytes).toBe(raw.length + br.length
            + payload.getEncoded('gzip')!.length);
    });

    it('does nothing for an incompressible type or no encoding', async () => {
        const raw = Buffer.alloc(4096, 1);
        const png = new CompressedPayload(raw, 'image/png');
        await png.prepare('br');
        expect(png.getEncoded('br')).toBeUndefined();
        const json = new CompressedPayload(raw, 'application/json');
        await json.prepare(undefined);
        expect(json.cachedBytes).toBe(raw.length);
    });
});
