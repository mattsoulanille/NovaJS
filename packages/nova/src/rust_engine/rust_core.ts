import type { World } from 'nova_ecs/world';
import type { SimulationCoreFactory } from '../communication/simulation_core.js';

/**
 * The Rust engine behind the bridge host's interface (simulation_core.ts).
 *
 *     const engine = await startRustEngine(module, tables);
 *     const makeCore = await rustCoreFactory(engine, world);
 *     new SimulationBridgeHost(world, gameData, { makeCore });
 *
 * Each of the two waits rejects with an EngineRefusal if the engine can't do
 * it: that game, or that system, is then the standard engine's to play. Once
 * the host is made the engine says no by SimulationCore.refusal alone.
 */

/**
 * Why the engine does not play something: `message` is a whole sentence for
 * the player, without the full stop. `detail` is for the log: the engine's own words, if
 * there are any.
 */
export class EngineRefusal extends Error {
    constructor(sentence: string, readonly detail?: string) {
        super(sentence);
        this.name = 'EngineRefusal';
    }
}

/**
 * The engine with the game's tables, to be kept from system to system. It
 * plays one room at a time: the core of the room before must have been closed
 * (the host does so when it leaves it), or it refuses from then on. If the
 * wasm itself breaks, the next rustCoreFactory starts a new instance.
 */
export interface RustEngine {
    /** Of the tables (game_tables.ts). */
    readonly dataId: string;
}

/**
 * Starts the engine and looks through the data (whatRustCannotPlay), which
 * needs not be done beside this. `module`: fetch_engine.ts; `tables`: the bytes
 * of /gameData/engineTables.json. Takes 0.1 to 0.3 s without a break: call it
 * in the worker.
 */
export async function startRustEngine(_module: WebAssembly.Module, _tables: Uint8Array): Promise<RustEngine> {
    throw new EngineRefusal('The Rust engine is not connected yet');
}

/**
 * Loads the room of `world` into the engine, and gives what the host makes its
 * core with, once. `world` is the host's own: what makeSystem made, with its
 * communicator, and never stepped. The engine reads it and leaves it as it is.
 */
export async function rustCoreFactory(_engine: RustEngine, _world: World): Promise<SimulationCoreFactory> {
    throw new EngineRefusal('The Rust engine is not connected yet');
}
