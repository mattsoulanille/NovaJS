import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { startBuiltEngine } from './built_engine.js';
import type { RustEngine } from './rust_core.js';

/**
 * The built engine for a spec, which is pending without one: `npm test` alone
 * does not build it. With NOVA_NEEDS_RUST set (scripts/rust_specs.mjs) that is
 * a failure.
 */
export async function engineForSpec(gameData: SimulationGameDataInterface): Promise<RustEngine> {
    try {
        return await startBuiltEngine(gameData);
    } catch (error) {
        // (Not one that is there and does not start.)
        if (!process.env.NOVA_NEEDS_RUST && /npm run build:rust/.test(String(error))) {
            pending(String(error));
        }
        throw error;
    }
}
