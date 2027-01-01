import 'jasmine';
import * as Comlink from 'comlink';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import { SimulationBridgeClosedError } from '../communication/async_simulation_bridge_client.js';
import { KeptSimulation, KeptWorker } from './kept_worker.js';

const LIMIT = 60;
const serializer = {} as Serializer;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What a worker does when it is told to leave its system. */
type Leaves = () => boolean | Promise<boolean>;

/** A worker as the page sees one, and what it was told. */
class FakeWorker {
    readonly told: string[] = [];
    ended = false;
    private readonly channel = new MessageChannel();
    readonly postMessage = this.channel.port1.postMessage.bind(this.channel.port1);
    /** Of a script that does not load. */
    breaks: () => void = () => { };
    readonly addEventListener = (type: string, listener: EventListener, options?: object) => {
        if (type === 'error') {
            this.breaks = () => listener(new Event('error'));
        } else {
            this.channel.port1.addEventListener(type, listener, options);
        }
    };
    readonly removeEventListener = this.channel.port1.removeEventListener.bind(this.channel.port1);
    readonly start = this.channel.port1.start.bind(this.channel.port1);

    constructor(leaves: Leaves, prepares: () => void | Promise<void>) {
        let systems = 0;
        Comlink.expose({
            openSystem: (port: MessagePort) => {
                const name = `system ${++systems}`;
                this.told.push(name);
                this.ports.push(port);
                Comlink.expose({
                    step: async () => { this.told.push(`a step of ${name}`); return 1; },
                }, port as unknown as Comlink.Endpoint);
            },
            prepare: () => {
                this.told.push('prepare');
                return prepares();
            },
            leaveSystem: () => {
                this.told.push('leave');
                return leaves();
            },
        }, this.channel.port2 as unknown as Comlink.Endpoint);
    }
    private readonly ports: MessagePort[] = [];

    terminate() {
        this.ended = true;
        [this.channel.port1, this.channel.port2, ...this.ports].forEach(port => port.close());
    }
}

describe('the worker that is kept from system to system', () => {
    let workers: FakeWorker[], kept: KeptWorker, leaves: Leaves, prepares: () => void | Promise<void>;
    const ENGINE = { module: {} as WebAssembly.Module, tables: new Uint8Array(1) };

    beforeEach(() => {
        workers = [];
        leaves = () => true;
        prepares = () => { };
        kept = new KeptWorker(() => {
            const worker = new FakeWorker(() => leaves(), () => prepares());
            workers.push(worker);
            return worker as unknown as Worker;
        }, LIMIT, LIMIT);
    });
    afterEach(() => {
        kept.end();
        workers.forEach(worker => worker.terminate());
    });

    /** What opening the next system came to, and after how long. */
    async function timed<T>(what: Promise<T>): Promise<[T, number]> {
        const from = performance.now();
        return [await what, performance.now() - from];
    }

    it('plays one system after another, and hears nothing more of the one before', async () => {
        const first = await kept.open(serializer);
        await first.client.step();
        await first.client.close();
        void first.host.step();
        const second = await kept.open(serializer);
        await second.client.step();
        void first.host.step();
        await wait(10);
        expect(workers.length).toBe(1);
        expect(workers[0]!.ended).toBeFalse();
        expect(workers[0]!.told).toEqual(['system 1', 'a step of system 1', 'leave', 'system 2', 'a step of system 2']);
        // (Closed once more, it is not the second that is left.)
        await first.client.close();
        await second.client.step();
        expect(workers[0]!.told.filter(what => what === 'leave').length).toBe(1);
    });

    it('is ended when it says that its engine is not to be had again, or breaks as it leaves', async () => {
        for (const how of [() => false, () => { throw new Error('made up'); }]) {
            leaves = how;
            await (await kept.open(serializer)).client.close();
            const { client } = await kept.open(serializer);
            await client.step();
            expect(workers.length).toBe(2);
            expect(workers.map(worker => worker.ended)).toEqual([true, false]);
            kept.end();
            workers = [];
        }
    });

    it('is ended when it does not answer in time; the page does not wait for it as it leaves', async () => {
        leaves = () => new Promise(() => { });
        const { client } = await kept.open(serializer);
        const [, closing] = await timed(client.close());
        expect(closing).toBeLessThan(LIMIT / 2);
        const [, opening] = await timed(kept.open(serializer));
        expect(opening).toBeGreaterThan(LIMIT / 2);
        // (A busy computer.)
        expect(opening).toBeLessThan(LIMIT * 4);
        expect(workers.map(worker => worker.ended)).toEqual([true, false]);
    });

    it('is not ended for the page\'s being busy while the answer came', async () => {
        const { client } = await kept.open(serializer);
        void client.close();
        // (The worker is told only after this: its answer comes when the time is over.)
        for (const from = performance.now(); performance.now() - from < LIMIT * 1.5;) { /* a long frame */ }
        await kept.open(serializer);
        expect(workers.length).toBe(1);
    });

    it('is waited for no longer than one timer takes in a tab in the background', async () => {
        const real = setTimeout, SLOW = 200;
        spyOn(globalThis, 'setTimeout').and.callFake(((call: () => void, ms = 0) => real(call, Math.max(ms, SLOW))) as typeof setTimeout);
        leaves = () => new Promise(() => { });
        await (await kept.open(serializer)).client.close();
        const [, opening] = await timed(kept.open(serializer));
        expect(opening).toBeGreaterThan(SLOW * 0.9);
        expect(opening).toBeLessThan(SLOW * 2);
        expect(workers.map(worker => worker.ended)).toEqual([true, false]);
    });

    it('goes to the last of two that ask for it while it leaves', async () => {
        let left: (sound: boolean) => void = () => { };
        leaves = () => new Promise(resolve => { left = resolve; });
        await (await kept.open(serializer)).client.close();
        const jump = kept.open(serializer), other = kept.open(serializer);
        await wait(5);
        left(true);
        await expectAsync(jump).toBeRejectedWithError(SimulationBridgeClosedError, 'Simulation bridge closed');
        await (await other).client.step();
        expect(workers.length).toBe(1);
        expect(workers[0]!.told).toEqual(['system 1', 'leave', 'system 2', 'a step of system 2']);
    });

    it('is ended with a system that nobody left', async () => {
        await kept.open(serializer);
        const { client } = await kept.open(serializer);
        // (The entry into the first one fails only now.)
        kept.end(workers[0] as unknown as Worker);
        await client.step();
        expect(workers.map(worker => worker.ended)).toEqual([true, false]);
    });

    it('is not made for a system that is given up as the one before is left', async () => {
        leaves = () => new Promise(() => { });
        await (await kept.open(serializer)).client.close();
        const jump = kept.open(serializer);
        await wait(1);
        kept.end();
        expect(workers[0]!.ended).toBeTrue();
        await expectAsync(jump).toBeRejectedWithError(SimulationBridgeClosedError, 'Simulation bridge closed');
        await wait(LIMIT * 2);
        expect(workers.length).toBe(1);
        const [{ client }] = await timed<KeptSimulation>(kept.open(serializer));
        await client.step();
        expect(workers.length).toBe(2);
        expect(workers[1]!.ended).toBeFalse();
    });

    describe('made before there is a system for it', () => {
        it('plays the first one', async () => {
            kept.prepare(ENGINE);
            await (await kept.open(serializer)).client.step();
            kept.prepare(ENGINE);
            await wait(5);
            expect(workers.length).toBe(1);
            expect(workers[0]!.told).toEqual(['prepare', 'system 1', 'a step of system 1']);
        });

        it('is ended when it can not be had, and the first system has another', async () => {
            const failures: [() => void | Promise<void>, () => void][] = [
                [() => { throw new Error('made up'); }, () => { }],
                [() => new Promise(() => { }), () => workers[0]!.breaks()],
                [() => new Promise(() => { }), () => { /* never heard of again */ }],
            ];
            for (const [how, then] of failures) {
                for (const waits of [true, false]) {
                    prepares = how;
                    kept.prepare(ENGINE);
                    const first = waits ? kept.open(serializer) : undefined;
                    then();
                    await wait(LIMIT * 2);
                    expect(workers[0]!.ended).toBeTrue();
                    await (await (first ?? kept.open(serializer))).client.step();
                    expect(workers.length).toBe(2);
                    expect(workers[1]!.ended).toBeFalse();
                    kept.end();
                    workers = [];
                }
            }
        });

        it('says nothing if there are no workers at all', () => {
            const none = new KeptWorker(() => { throw new Error('made up'); });
            expect(() => none.prepare(ENGINE)).not.toThrow();
        });

        it('goes when it is not wanted', async () => {
            kept.prepare(ENGINE);
            kept.end();
            expect(workers[0]!.ended).toBeTrue();
            await wait(LIMIT * 2);
            expect(workers.length).toBe(1);
        });
    });
});
