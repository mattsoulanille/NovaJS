import * as Comlink from 'comlink';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import {
    AsyncSimulationBridgeClient, SimulationBridgeClosedError,
} from '../communication/async_simulation_bridge_client.js';
import type { EngineRequest } from '../communication/engine_cores.js';
import type {
    BrowserSimulationBridgeWorkerApi, KeptSimulationWorkerApi,
} from '../communication/simulation_bridge_browser_worker.js';

/**
 * How long a worker may take to leave a system before it is ended. One that is
 * at a long tick is not waited for: a new one takes little longer to start.
 */
export const LEAVE_LIMIT_MS = 300;
/** The same for one that was made before there was a system for it (prepare). */
const PREPARE_LIMIT_MS = 5000;
/** When that time is over, the page reads what has come so many times before it
 * gives up: one that was busy for as long may have the answer there already. (By
 * messages, not by timers: in a tab in the background each of those takes a
 * second, and after a while a minute.) */
const LAST_READS = 6;

/** A system's simulation: its worker, and the two ends of its bridge. */
export interface KeptSimulation {
    readonly worker: Worker;
    readonly host: Comlink.Remote<BrowserSimulationBridgeWorkerApi>;
    readonly client: AsyncSimulationBridgeClient;
}

/**
 * ============================================================================
 * One simulation worker from system to system (docs/rust_engine.md)
 * ============================================================================
 *
 * For pages that play on the Rust engine: the worker, the compiled wasm and
 * the game's tables in it stay. (A page on the standard engine makes a worker
 * for each system and has none of these: client/system_entry.ts.)
 *
 * Each system has a channel of its own to a host of its own. Closing the
 * system's bridge closes the channel, so that nothing late gets from one
 * system to another, and has the worker close what it played. Only a worker
 * that says in time that it did, and that the engine in it is sound, is given
 * the next system; any other is ended, and the next system gets a new one.
 */
export class KeptWorker {
    private running?: { readonly worker: Worker, readonly root: Comlink.Remote<KeptSimulationWorkerApi> };
    /** Of the system that it plays. */
    private channel?: MessagePort;
    /** The system before, until the worker has left it or was ended. */
    private leaving?: Promise<void>;
    /** A worker that is being made ready before there is a system for it. */
    private preparing?: Promise<void>;
    /** The one that waits for the worker. */
    private asked?: object;

    constructor(private readonly make: () => Worker, private readonly limitMs = LEAVE_LIMIT_MS,
        private readonly prepareLimitMs = PREPARE_LIMIT_MS) { }

    /**
     * Makes the worker, with its engine, before there is a system for it. If
     * that fails, for whatever reason, nobody hears of it: the worker is ended,
     * and the first system gets a new one.
     */
    prepare(engine: Pick<EngineRequest, 'module' | 'tables'>): void {
        if (this.running) {
            return;
        }
        let running: NonNullable<KeptWorker['running']>;
        try {
            running = this.start();
        } catch {
            return;
        }
        this.preparing = Promise.race([
            new Promise<boolean>(resolve => running.worker.addEventListener('error', () => resolve(false), { once: true })),
            running.root.prepare(engine).then(() => true, () => false),
            this.limit(this.prepareLimitMs),
        ]).then(ready => {
            if (this.running === running) {
                this.preparing = undefined;
                if (!ready) {
                    // (Not `end`: a system may be waiting for its worker.)
                    running.worker.terminate();
                    this.running = undefined;
                }
            }
        });
    }

    /** For the next system. Rejects if the worker is ended (`end`) before. */
    async open(serializer: Serializer): Promise<KeptSimulation> {
        const asked = this.asked = {};
        await this.leaving;
        await this.preparing;
        if (this.asked !== asked) {
            throw new SimulationBridgeClosedError();
        }
        if (this.channel) {
            // (Nobody closed the one before.)
            this.end();
        }
        this.asked = undefined;
        const { worker, root } = this.start();
        const { port1, port2 } = new MessageChannel();
        this.channel = port1;
        // (That it has come is known by the first answer on it.)
        void root.openSystem(Comlink.transfer(port2, [port2]));
        const host = Comlink.wrap<BrowserSimulationBridgeWorkerApi>(port1);
        return {
            worker, host,
            client: new AsyncSimulationBridgeClient(host, serializer, () => this.leave(port1)),
        };
    }

    private start() {
        if (!this.running) {
            const worker = this.make();
            this.running = { worker, root: Comlink.wrap<KeptSimulationWorkerApi>(worker) };
        }
        return this.running;
    }

    /** Returns at once: what the page does next need not wait for it. */
    private leave(channel: MessagePort) {
        const { running } = this;
        if (this.channel !== channel || !running) {
            return;
        }
        this.channel = undefined;
        channel.close();
        this.leaving = Promise.race([
            running.root.leaveSystem().catch(() => false), this.limit(this.limitMs),
        ]).then(left => {
            if (this.running === running) {
                this.leaving = undefined;
                if (!left) {
                    running.worker.terminate();
                    this.running = undefined;
                }
            }
        });
    }

    private async limit(ms: number): Promise<false> {
        await new Promise(resolve => setTimeout(resolve, ms));
        for (let read = 0; read < LAST_READS; read++) {
            const { port1, port2 } = new MessageChannel();
            await new Promise(resolve => {
                port1.onmessage = resolve;
                port2.postMessage(undefined);
            });
            port1.close();
        }
        return false;
    }

    /** The worker goes, whatever it is at; with `worker` given, only if that
     * is still the one. The next system gets a new one. */
    end(worker = this.running?.worker) {
        if (worker !== this.running?.worker) {
            return;
        }
        this.running?.worker.terminate();
        this.channel?.close();
        this.running = this.channel = this.leaving = this.preparing = this.asked = undefined;
    }
}
