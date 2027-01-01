import * as Comlink from 'comlink';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import {
    AsyncSimulationBridgeClient, SimulationBridgeClosedError,
} from '../communication/async_simulation_bridge_client.js';
import type {
    BrowserSimulationBridgeWorkerApi, KeptSimulationWorkerApi,
} from '../communication/simulation_bridge_browser_worker.js';

/**
 * How long a worker may take to leave a system before it is ended. One that is
 * at a long tick is not waited for: a new one takes little longer to start.
 */
export const LEAVE_LIMIT_MS = 300;
/** That time is counted in so many parts, each begun when the last is over: an
 * answer that is there already is read before a page that was busy gives up. */
const PARTS = 6;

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
    /** The one that waits for the worker. */
    private asked?: object;

    constructor(private readonly make: () => Worker, private readonly limitMs = LEAVE_LIMIT_MS) { }

    /** For the next system. Rejects if the worker is ended (`end`) before. */
    async open(serializer: Serializer): Promise<KeptSimulation> {
        const asked = this.asked = {};
        await this.leaving;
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
            running.root.leaveSystem().catch(() => false), this.limit(),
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

    private async limit(): Promise<false> {
        for (let part = 0; part < PARTS; part++) {
            await new Promise(resolve => setTimeout(resolve, this.limitMs / PARTS));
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
        this.running = this.channel = this.leaving = this.asked = undefined;
    }
}
