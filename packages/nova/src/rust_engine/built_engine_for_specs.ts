import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { startBuiltEngine } from './built_engine.js';
import type { EngineExports } from './engine_calls.js';
import type { RustCore, RustEngine } from './rust_core.js';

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

/**
 * From when `when` says so in a tick, or in another call of `names`,
 * `core`'s wasm is as after a trap: the call throws, and what is in there is
 * not to be asked anything more. Returns the calls that were made all the same.
 */
export function breaksDown(core: RustCore, when: () => boolean, names = ['step']): string[] {
    const calls = core['calls'], real = calls.exports, after: string[] = [];
    let broken = false;
    const exports = new Proxy({}, {
        get(_, name) {
            const value: unknown = Reflect.get(real, name);
            if (typeof value !== 'function') {
                return value;
            }
            return (...args: number[]): unknown => {
                if (broken) {
                    after.push(String(name));
                }
                if (broken || names.includes(String(name)) && when()) {
                    broken = true;
                    if (name === 'step') {
                        // (Half a tick is done.)
                        (real as unknown as EngineExports).step();
                    }
                    throw new WebAssembly.RuntimeError('unreachable');
                }
                return Reflect.apply(value, undefined, args);
            };
        },
    });
    Object.defineProperty(calls, 'exports', { value: exports });
    Object.defineProperty(calls, 'instance', { value: { exports } });
    return after;
}
