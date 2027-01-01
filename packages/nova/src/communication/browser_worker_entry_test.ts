import 'jasmine';
import * as Comlink from 'comlink';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { builtEngineForPage } from '../rust_engine/built_engine_for_specs.js';
import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { setupRoutes } from '../server/setup_routes.js';
import type { EngineRequest } from './engine_cores.js';
import type { BrowserSimulationBridgeWorkerApi, KeptSimulationWorkerApi } from './simulation_bridge_browser_worker.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';

/** The browser's worker, in this process: its global scope is an end of a
 * channel, and the server is a real one. */
describe('the worker that a page gives an engine', () => {
    let server: http.Server;
    let entry: Comlink.Remote<BrowserSimulationBridgeWorkerApi>;
    const page = new MessageChannel(), scope = globalThis as unknown as Record<string, unknown>;
    const NAMES = ['addEventListener', 'removeEventListener', 'postMessage', 'fetch'];
    let own: Record<string, PropertyDescriptor | undefined>;

    beforeAll(async () => {
        const app = express();
        setupRoutes(await getSyntheticGameData(), app, ...['html', 'bundle', 'map', 'worker', 'worker map']
            .map(name => `/nonexistent/${name}`) as [string, string, string, string, string],
        path.join(import.meta.dirname, '../../../settings'),
        { wireSendPolicy: 'strict', perfStats: false, byo: false });
        server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        const { port } = server.address() as AddressInfo, realFetch = globalThis.fetch;
        own = Object.fromEntries(NAMES.map(name => [name, Object.getOwnPropertyDescriptor(scope, name)]));
        Object.assign(scope, {
            addEventListener: page.port1.addEventListener.bind(page.port1),
            removeEventListener: page.port1.removeEventListener.bind(page.port1),
            postMessage: page.port1.postMessage.bind(page.port1),
            fetch: (path: string, ...rest: []) => realFetch(new URL(path, `http://127.0.0.1:${port}`), ...rest),
        });
        page.port1.start();
        await import('./simulation_bridge_browser_worker_entry.js');
        entry = Comlink.wrap<BrowserSimulationBridgeWorkerApi>(page.port2 as unknown as Comlink.Endpoint);
    });
    afterAll(async () => {
        for (const name of NAMES) {
            const was = own[name];
            if (was) { Object.defineProperty(scope, name, was); } else { delete scope[name]; }
        }
        page.port1.close();
        page.port2.close();
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });

    async function enter(engine: EngineRequest) {
        const differences: CoreDifference[] = [];
        const { engineRefusal } = await entry.init({ systemId: SYNTHETIC.systems.thessaly, engine,
            // (Without an id: there is no room to wait for.)
            roomState: { peers: new Set(), connected: true, servers: new Set() } },
        Comlink.proxy(() => { }), Comlink.proxy(() => { }),
        Comlink.proxy((difference: CoreDifference) => { differences.push(difference); }));
        // (Told by a message of its own.)
        await new Promise(resolve => setTimeout(resolve, 20));
        return { differences, engineRefusal };
    }

    /** A wasm without anything in it. */
    const noEngine = async () => ({ tables: new Uint8Array(),
        module: await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) });

    it('plays both with `both`, and hands the page their difference; with `rust` that one alone', async () => {
        const engine = await builtEngineForPage(await getSyntheticGameData());
        spyOn(console, 'error');
        spyOn(console, 'warn');
        const { hashes } = TypeScriptCore.prototype;
        spyOn(TypeScriptCore.prototype, 'hashes').and.callFake(function (this: TypeScriptCore) {
            return { ...hashes.call(this), hash: '01234567' };
        });
        const both = await enter({ kind: 'both', ...engine });
        expect(both.differences.length).toBe(1);
        expect(both.differences[0]!.fileName).toMatch(/^rust_differs_/);
        expect(JSON.parse(both.differences[0]!.report)).toEqual(jasmine.objectContaining({
            hash: { rust: jasmine.stringMatching(/^[0-9a-f]{8}$/), typescript: '01234567' } }));
        expect(both.engineRefusal).toBe('The Rust engine did not play this as the standard engine does');
        const alone = await enter({ kind: 'rust', ...engine });
        expect(alone.differences).toEqual([]);
        // (There is no server in that room.)
        expect(alone.engineRefusal).toBe('There was no room to join');
    }, 60_000);

    it('says why the engine did not start', async () => {
        spyOn(console, 'warn');
        const { engineRefusal } = await enter({ kind: 'rust', ...await noEngine() });
        expect(engineRefusal).toBe('The Rust engine failed to start');
    }, 60_000);

    it('as it leaves a system lets go of what the page gave it to call, and is not to be had again if the engine did not start', async () => {
        spyOn(console, 'warn');
        const worker = entry as unknown as Comlink.Remote<KeptSimulationWorkerApi>;
        let released = 0;
        const call = () => Comlink.proxy(Object.assign(() => { }, { [Comlink.finalizer]: () => { released++; } }));
        const { port1, port2 } = new MessageChannel();
        await worker.openSystem(Comlink.transfer(port2, [port2 as unknown as Transferable]) as unknown as MessagePort);
        const host = Comlink.wrap<BrowserSimulationBridgeWorkerApi>(port1 as unknown as Comlink.Endpoint);
        const { engineRefusal } = await host.init({ systemId: SYNTHETIC.systems.thessaly, engine: { kind: 'rust', ...await noEngine() },
            roomState: { peers: new Set(), connected: true, servers: new Set() } }, call(), call(), call());
        expect(engineRefusal).toBe('The Rust engine failed to start');
        expect(released).toBe(0);
        expect(await worker.leaveSystem()).toBeFalse();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(released).toBe(3);
        port1.close();
    }, 60_000);
});
