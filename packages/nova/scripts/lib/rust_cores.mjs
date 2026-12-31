// The Rust engine as the second core of `late_inputs_fuzz.mjs --cores=scripts/lib/rust_cores.mjs`. All players of a run play on one instance, one
// after another, as a client keeps it from system to system.
import { startBuiltEngine } from '../../dist/src/rust_engine/built_engine.js';
import { rustCoreFactory } from '../../dist/src/rust_engine/rust_core.js';

export const givesStates = false;

let engine;
export async function prepareCore(world, gameData) {
    engine ??= startBuiltEngine(gameData);
    return await rustCoreFactory(await engine, world);
}
