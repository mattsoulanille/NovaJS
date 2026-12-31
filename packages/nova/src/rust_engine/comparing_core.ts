import type { World } from 'nova_ecs/world';
import type { SimulationCoreFactory } from '../communication/simulation_core.js';
import { EngineRefusal, RustEngine } from './rust_core.js';

/**
 * Both engines at once: the player sees Rust's, and TypeScript plays the same
 * records beside it. At the first checkpoint whose hashes differ the core
 * refuses (SimulationCore.refusal), as Rust alone does for what it can't play,
 * and `onDifference` has what is needed to find out why.
 */
export interface CoreDifference {
    /** The first checkpoint at which they differed. */
    tick: number;
    /** What to call the file. */
    fileName: string;
    /** A JSON text that rust/ts_harness replays: both hashes and their parts,
     * the room or baseline that it began with, and all records since. */
    report: string;
}

/**
 * As rustCoreFactory. `makeWorld` makes another world of the same system, on
 * the same game data, for TypeScript to play on: the host's own stays as it is.
 * `onDifference` is called once at most, from within a call that plays ticks:
 * it only takes note.
 */
export async function comparingCoreFactory(_engine: RustEngine, _world: World,
    _makeWorld: () => Promise<World>,
    _onDifference: (difference: CoreDifference) => void): Promise<SimulationCoreFactory> {
    throw new EngineRefusal('The Rust engine is not connected yet');
}
