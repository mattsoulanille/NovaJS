import 'jasmine';
import * as Comlink from 'comlink';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { builtEngineForPage } from '../rust_engine/built_engine_for_specs.js';
import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { setupRoutes } from '../server/setup_routes.js';
import { DID_NOT_AGREE } from './convictions.js';
import type { EngineRequest } from './engine_cores.js';
import { unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { RollbackRelay } from './rollback_relay.js';
import type { BrowserSimulationBridgeWorkerApi, KeptSimulationWorkerApi } from './simulation_bridge_browser_worker.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';

/** The browser's worker, in this process: its global scope is an end of a
 * channel, and the server is a real one. */
describe('the worker that a page gives an engine', () => {
    let server: http.Server;
    let entry: Comlink.Remote<BrowserSimulationBridgeWorkerApi>;
    let page: MessageChannel, workers = 0;
    const scope = globalThis as unknown as Record<string, unknown>;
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
            fetch: (path: string, ...rest: []) => realFetch(new URL(path, `http://127.0.0.1:${port}`), ...rest),
        });
    });
    /** (A worker for each spec: an engine that did not start is not tried again.) */
    beforeEach(async () => {
        page = new MessageChannel();
        const { port1 } = page;
        Object.assign(scope, {
            addEventListener: port1.addEventListener.bind(port1),
            removeEventListener: port1.removeEventListener.bind(port1),
            postMessage: port1.postMessage.bind(port1),
        });
        port1.start();
        await import(`./simulation_bridge_browser_worker_entry.js?${workers++}`);
        entry = Comlink.wrap<BrowserSimulationBridgeWorkerApi>(page.port2 as unknown as Comlink.Endpoint);
    });
    afterEach(() => {
        page.port1.close();
        page.port2.close();
    });
    afterAll(async () => {
        for (const name of NAMES) {
            const was = own[name];
            if (was) { Object.defineProperty(scope, name, was); } else { delete scope[name]; }
        }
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

    /** Is in that system, whose room finds it to have something else; until it is there again. */
    async function disagree(host: Comlink.Remote<BrowserSimulationBridgeWorkerApi>, systemId: string, engine: EngineRequest) {
        const comm = new MockCommunicator('server'), differences: CoreDifference[] = [];
        comm.peers.current.next(new Set(['server', 'me']));
        const relay = new RollbackRelay(comm, { autoClock: false, roomSeed: 7 });
        comm.sendMessage = message => { void host.receiveRoomMessage('server', message); };
        const { engineRefusal } = await host.init({ systemId, engine,
            roomState: { uuid: 'me', peers: new Set(['server', 'me']), connected: true, servers: new Set(['server']) } },
        Comlink.proxy((message: unknown) => { comm.messages.next({ source: 'me', message: message as never }); }), Comlink.proxy(() => { }),
        Comlink.proxy((difference: CoreDifference) => { differences.push(difference); }));
        expect(engineRefusal).toBeUndefined();
        const play = async () => {
            relay.advanceTicks(1);
            relay['sendTickSync']();
            await host.stepAndSnapshot(1);
            return await host.status();
        };
        while ((await play()).tick < 70) { /* goes on */ }
        comm.sendMessage(wrapRollbackMessage({ kind: 'desync', tick: 60, hashes: [['me', 'mine'], ['other', 'theirs']], canonical: 'theirs' }));
        let status = await play();
        for (let i = 0; i < 1000 && (status.recovery || !status.rollbackEvents?.['resync']); i++) {
            status = await play();
            await new Promise(resolve => setTimeout(resolve));
        }
        expect(status.recovery).toBeUndefined();
        expect(status.rollbackEvents!['resync']).toBe(1);
        relay.close();
        return { refusal: status.coreRefusal, differences };
    }

    for (const keeps of [true, false]) {
        it(`${keeps ? 'takes along from system to system how often the room had something else, and hands the page the report'
            : 'begins anew with that when the page has to make another worker'}`, async () => {
            const engine = { kind: 'rust', ...await builtEngineForPage(await getSyntheticGameData()) } as const;
            spyOn(console, 'error');
            spyOn(console, 'warn');
            spyOn(console, 'log');
            const worker = entry as unknown as Comlink.Remote<KeptSimulationWorkerApi>, seen = [];
            const { thessaly, kestrel } = SYNTHETIC.systems;
            for (const systemId of [thessaly, kestrel]) {
                if (keeps) {
                    const { port1, port2 } = new MessageChannel();
                    await worker.openSystem(Comlink.transfer(port2, [port2 as unknown as Transferable]) as unknown as MessagePort);
                    seen.push(await disagree(Comlink.wrap<BrowserSimulationBridgeWorkerApi>(port1 as unknown as Comlink.Endpoint), systemId, engine));
                    expect(await worker.leaveSystem()).toBe(seen.length === 1);
                    port1.close();
                } else {
                    // (A worker of its own each time: what is kept is the other way's.)
                    seen.push(await disagree(entry, systemId, engine));
                }
            }
            expect(seen.map(({ refusal }) => refusal)).toEqual([undefined, keeps ? DID_NOT_AGREE : undefined] as string[]);
            expect(seen.map(({ differences }) => differences.length)).toEqual([0, keeps ? 1 : 0]);
            if (keeps) {
                const { convictions } = JSON.parse(seen[1]!.differences[0]!.report) as { convictions: { systemId: string, tick: number }[] };
                expect(convictions.map(({ systemId, tick }) => [systemId, tick])).toEqual([[thessaly, 60], [kestrel, 60]]);
            }
        }, 60_000);
    }

    for (const kind of ['rust', 'both'] as const) {
        it(`says both when the room does not let the page in, on ${kind}, and plays alone`, async () => {
            spyOn(console, 'error');
            spyOn(console, 'warn');
            const files = (fingerprint: string) => ({ fingerprint: fingerprint.repeat(32), plugins: [] });
            const comm = new MockCommunicator('server'), asked: string[] = [];
            comm.peers.current.next(new Set(['server', 'me']));
            const relay = new RollbackRelay(comm, { autoClock: false, roomSeed: 7, data: files('a') });
            comm.sendMessage = message => { void entry.receiveRoomMessage('server', message); };
            const roomState = { uuid: 'me', peers: new Set(['server', 'me']), connected: true, servers: new Set(['server']) };
            const { joinRefusal, engineRefusal } = await entry.init({ systemId: SYNTHETIC.systems.thessaly,
                engine: { kind, ...await builtEngineForPage(await getSyntheticGameData()) }, dataDeclaration: files('b'), roomState },
            Comlink.proxy((message: unknown) => {
                asked.push(unwrapRollbackMessage(message)!.kind);
                comm.messages.next({ source: 'me', message: message as never });
            }), Comlink.proxy(() => { }), Comlink.proxy(() => { }));
            expect(joinRefusal).toMatch(/data/);
            expect(engineRefusal).toBe('The room did not let you in');
            expect(asked).toEqual(['joinRequest']);
            // Its line drops, and the next one brings the server and another id.
            await entry.updateRoomState({ ...roomState, connected: false });
            await entry.updateRoomState({ ...roomState, uuid: 'me again' });
            for (let i = 0; i < 300; i++) {
                await entry.stepAndSnapshot(1);
            }
            const { tick, resyncFailed, rollbackEvents } = await entry.status();
            expect(tick).toBe(300);
            expect(resyncFailed).toBeUndefined();
            expect(rollbackEvents).toEqual({ identityChanged: 1 });
            expect(asked).toEqual(['joinRequest']);
            relay.close();
        }, 60_000);
    }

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
