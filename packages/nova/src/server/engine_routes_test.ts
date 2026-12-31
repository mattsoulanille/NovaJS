import 'jasmine';
import express from 'express';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import type { GameDataInterface } from 'novadatainterface/game_data_interface';
import { ENGINE_SOURCES } from '../common/generated_build_version.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { EngineManifest, engineMisfit, engineNeeds } from '../rust_engine/engine_manifest.js';
import { fetchEngine } from '../rust_engine/fetch_engine.js';
import { makeGameTables } from '../rust_engine/game_tables.js';
import { alteredGameData } from '../test_support/altered_game_data.js';
import { engineLogLine, registerEngineRoutes } from './engine_routes.js';
import { setupRoutes } from './setup_routes.js';

async function listen(app: express.Express) {
    const server = await new Promise<http.Server>(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>((resolve, reject) => {
            server.closeAllConnections();
            server.close(err => err ? reject(err) : resolve());
        }),
    };
}

describe("the route of the Rust engine's tables", () => {
    const servers: { close(): Promise<void> }[] = [];
    afterAll(() => Promise.all(servers.map(server => server.close())));

    async function serve(gameData: GameDataInterface) {
        const app = express();
        const none = '/nonexistent';
        setupRoutes(gameData, app, none, none, none, none, none, none,
            { wireSendPolicy: 'recover', perfStats: false, byo: false });
        const server = await listen(app);
        servers.push(server);
        return `${server.url}/gameData/engineTables.json`;
    }

    /** The synthetic game, `change`d in its shïps; `asked` are the rows somebody wanted. */
    async function game(change: (ship: object) => object = ship => ship) {
        const { data, ids } = await getSyntheticGameData();
        const asked: string[] = [];
        const tables = Object.fromEntries(Object.entries(data).map(([type, table]) => [type, {
            get: async (id: string) => {
                asked.push(id);
                const row = await table.get(id);
                return type === 'Ship' ? change(row as object) : row;
            },
        }]));
        return { asked, gameData: { data: tables, ids } as unknown as GameDataInterface };
    }

    it('makes them when first asked, once, and sends them compressed', async () => {
        const { asked, gameData } = await game();
        const url = await serve(gameData);
        expect(asked).toEqual([]);
        const [response, again] = await Promise.all(
            [1, 2].map(() => fetch(url, { headers: { 'Accept-Encoding': 'br' } }))) as [Response, Response];
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(response.headers.get('content-encoding')).toBe('br');
        const want = await makeGameTables(await getSyntheticGameData());
        expect(Buffer.compare(Buffer.from(await response.arrayBuffer()), want.bytes)).toBe(0);
        await again.arrayBuffer();
        const times = asked.length;
        await (await fetch(url)).arrayBuffer();
        expect(asked.length).toBe(times);
    });

    it('lets the rooms have their turn while it makes them', async () => {
        const synthetic = await getSyntheticGameData();
        await makeGameTables(synthetic);
        // Turns that others had by the time each row was asked for, each
        // of which holds the thread for a while.
        let turns = 0;
        const seen: number[] = [];
        const data = Object.fromEntries(Object.entries(synthetic.data).map(([type, table]) => [type, {
            get: async (id: string) => {
                const until = performance.now() + 1;
                while (performance.now() < until) { /* As parsing a sprite sheet does. */ }
                seen.push(turns);
                return table.get(id);
            },
        }]));
        const url = await serve({ data, ids: synthetic.ids } as unknown as GameDataInterface);
        const other = setInterval(() => { turns++; }, 0);
        try {
            expect((await fetch(url)).status).toBe(200);
        } finally {
            clearInterval(other);
        }
        expect(seen.length).toBeGreaterThan(50);
        // (Every third row or so; all in one turn without.)
        expect(new Set(seen).size).toBeGreaterThan(seen.length / 10);
    });

    it('answers 500 while a row fails for a moment, and keeps nothing of that', async () => {
        const synthetic = await getSyntheticGameData();
        let failures = 3;
        const url = await serve(alteredGameData(synthetic, {
            Weapon: { 'nova:128': row => {
                if (failures-- > 0) {
                    throw new Error('EMFILE: too many open files');
                }
                return row;
            } },
        }) as unknown as GameDataInterface);
        spyOn(console, 'warn');
        const failed = await fetch(url);
        expect(failed.status).toBe(500);
        expect(failed.headers.get('etag') ?? '').not.toContain(await (await makeGameTables(synthetic)).dataId.slice(0, 16));
        const tables = await (await fetch(url)).json() as { gameData: { Weapon: object } };
        expect(Object.keys(tables.gameData.Weapon)).toContain('nova:128');
    });

    it('lets nobody keep them past a change of the data', async () => {
        const url = await serve((await game()).gameData);
        const response = await fetch(url);
        await response.arrayBuffer();
        // Asked for at each use, and named by what is in them.
        expect(response.headers.get('cache-control')).toBe('no-cache');
        const etag = response.headers.get('etag')!;
        const headers = { 'If-None-Match': etag, 'Cache-Control': 'no-cache' };
        expect((await fetch(url, { headers })).status).toBe(304);
        // The same browser, and a server with another data set.
        const other = await serve((await game(ship => ({ ...ship, cost: 1 }))).gameData);
        const changed = await fetch(other, { headers });
        expect(changed.status).toBe(200);
        expect(changed.headers.get('etag')).not.toBe(etag);
    });

    it('answers 500 for a game without its rows, and makes them when they are back', async () => {
        const { gameData } = await game();
        const govts = gameData.data.Govt;
        let away = true;
        (gameData.data as { Govt: unknown }).Govt = {
            get: async (id: string) => {
                if (away) {
                    throw Object.assign(new Error('gone'), { name: 'NovaIDNotFoundError' });
                }
                return govts.get(id);
            },
        };
        const warn = spyOn(console, 'warn');
        const url = await serve(gameData);
        expect((await fetch(url)).status).toBe(500);
        expect(warn).toHaveBeenCalled();
        away = false;
        expect((await fetch(url)).status).toBe(200);
    });
});

describe('the routes of the Rust engine', () => {
    /** A wasm of nothing, but for 400 bytes that a compiler passes over (a section of no meaning, by the name "x"). */
    const WASM = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 0x92, 3, 1, 0x78, ...new Array<number>(400).fill(7)]);
    const sha256 = createHash('sha256').update(WASM).digest('hex');
    let dir: string;
    let server: { url: string, close(): Promise<void> };
    let manifest: EngineManifest;

    beforeAll(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-engine-'));
        const app = express();
        registerEngineRoutes(app, dir);
        app.use('/', (_req, res) => { res.status(200).send('the page'); });
        server = await listen(app);
        manifest = {
            file: 'rust_engine_0123.wasm', bytes: WASM.length, sha256, rustc: 'rustc',
            ...await engineNeeds(),
        };
    });
    beforeEach(() => {
        fs.writeFileSync(path.join(dir, manifest.file), WASM);
        fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(manifest));
    });
    afterAll(async () => {
        await server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const answer = async () => (await fetch(`${server.url}/rust/engine.json`)).json() as
        Promise<{ engine: EngineManifest | null, reason?: string }>;

    it('say which engine there is, and serve it so that it compiles as it comes', async () => {
        const said = await fetch(`${server.url}/rust/engine.json`);
        expect(said.headers.get('cache-control')).toBe('no-cache');
        expect(await said.json()).toEqual({ engine: manifest });
        const wasm = await fetch(`${server.url}/rust/${manifest.file}`);
        // (compileStreaming takes this type and no other, without parameters.)
        expect(wasm.headers.get('content-type')).toBe('application/wasm');
        expect(wasm.headers.get('cache-control')).toContain('immutable');
        await WebAssembly.compileStreaming(wasm);
        // It has some megabytes.
        for (const encoding of ['br', 'gzip']) {
            const sent = await fetch(`${server.url}/rust/${manifest.file}`, { headers: { 'Accept-Encoding': encoding } });
            expect(sent.headers.get('content-encoding')).toBe(encoding);
            expect(new Uint8Array(await sent.arrayBuffer())).toEqual(WASM);
        }
        expect((await fetchEngine(server.url)).module).toBeInstanceOf(WebAssembly.Module);
    });

    it('say that there is none where nobody built it', async () => {
        fs.rmSync(path.join(dir, 'engine.json'));
        expect(await answer()).toEqual(
            { engine: null, reason: 'this server was built without the Rust engine' });
        expect((await fetch(`${server.url}/rust/${manifest.file}`)).status).toBe(404);
        expect(await fetchEngine(server.url)).toEqual(
            { reason: 'this server was built without the Rust engine' });
    });

    it('keep back an engine of other sources or other systems', async () => {
        for (const [stale, reason] of [
            [{ sources: 'others' }, /other sources/], [{ systems: 'others' }, /other systems/],
        ] as const) {
            fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ ...manifest, ...stale }));
            const { engine, reason: said } = await answer();
            expect(engine).toBeNull();
            expect(said).toMatch(reason);
            expect((await fetch(`${server.url}/rust/${manifest.file}`)).status).toBe(404);
        }
    });

    it('serve no other file, and no page for one that is not there', async () => {
        fs.writeFileSync(path.join(dir, 'other.wasm'), WASM);
        for (const file of ['other.wasm', '..%2Fengine.json', 'nope']) {
            expect((await fetch(`${server.url}/rust/${file}`)).status).withContext(file).toBe(404);
        }
        for (const file of ['../../secret.wasm', '', 7]) {
            fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ ...manifest, file }));
            expect((await answer()).reason).withContext(String(file)).toMatch(/damaged/);
        }
        fs.writeFileSync(path.join(dir, 'engine.json'), '{"file":');
        expect((await answer()).reason).toMatch(/damaged/);
    });

    it('leave a page of another build without one', async () => {
        // (An older server knows its own engine to fit; the page asks for itself.)
        const needs = { sources: 'mine', systems: 'mine' };
        const engine = { ...manifest, ...needs };
        expect(engineMisfit(engine, needs)).toBeUndefined();
        expect(engineMisfit({ ...engine, sources: 'theirs' }, needs)).toMatch(/other sources/);
        expect(engineMisfit({ ...engine, systems: 'theirs' }, needs)).toMatch(/other systems/);
        const asked: string[] = [];
        for (const [others, reason] of [[{ sources: 'theirs' }, /other sources/], [{ systems: 'theirs' }, /other systems/]] as const) {
            const theirServer = async (url: unknown) => {
                asked.push(String(url));
                return new Response(JSON.stringify({ engine: { ...manifest, ...others } }));
            };
            const got = await fetchEngine('', theirServer as typeof fetch);
            expect(got.module).toBeUndefined();
            expect((got as { reason: string }).reason).toMatch(reason);
        }
        // (And the wasm is not even asked for.)
        expect(asked).toEqual(['/rust/engine.json', '/rust/engine.json']);
        // A build without the Rust sources can't know which would fit.
        expect(engineMisfit({ ...engine, sources: '' }, { ...needs, sources: '' })).toMatch(/without/);
    });

    it('leave a page without one that is not the wasm of the manifest', async () => {
        const reason = 'the Rust engine did not arrive as the server has it';
        const other = WASM.slice();
        other[100] = 8;
        for (const wrong of [WASM.slice(0, 8), WASM.slice(0, 200), other]) {
            fs.writeFileSync(path.join(dir, manifest.file), wrong);
            expect(await fetchEngine(server.url)).withContext(`${wrong.length}`).toEqual({ reason });
        }
        // A page that cannot hash (http, from another machine) counts.
        spyOnProperty(globalThis.crypto, 'subtle').and.returnValue(undefined as unknown as SubtleCrypto);
        expect((await fetchEngine(server.url)).module).toBeDefined();
        fs.writeFileSync(path.join(dir, manifest.file), WASM.slice(0, 8));
        expect(await fetchEngine(server.url)).toEqual({ reason });
    });

    it('know the sources that lie beside this build', () => {
        expect(ENGINE_SOURCES).toMatch(/^[0-9a-f]{32}$/);
    });
});

describe('the server\'s log line about the Rust engine', () => {
    it('says why there is none, or which one there is', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-line-'));
        try {
            expect(await engineLogLine(dir)).toBe('No Rust engine: this server was built without the Rust engine');
            const needs = { sources: 's', systems: 'o' };
            fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(
                { ...needs, file: 'engine-01.wasm', bytes: 1, sha256: 'a', rustc: '1' }));
            expect(await engineLogLine(dir, () => Promise.resolve(needs)))
                .toBe('Rust engine: engine-01.wasm, for pages with ?engine=rust or ?engine=both');
            expect(await engineLogLine(dir, () => Promise.resolve({ ...needs, systems: 'p' })))
                .toBe('No Rust engine: the Rust engine runs other systems than this build');
            expect(await engineLogLine(dir, () => Promise.reject(new Error('x'))))
                .toBe('No Rust engine: Error: x');
        } finally {
            fs.rmSync(dir, { recursive: true });
        }
    });
});
