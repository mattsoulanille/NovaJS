import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { builtEngine, startBuiltEngine } from './built_engine.js';
import type { EngineCalls, EngineExports } from './engine_calls.js';
import type { RustCore, RustEngine } from './rust_core.js';

/**
 * The built engine for a spec, which is pending without one: `npm test` alone
 * does not build it. With NOVA_NEEDS_RUST set (scripts/rust_specs.mjs) that is
 * a failure.
 */
export async function engineForSpec(gameData: SimulationGameDataInterface): Promise<RustEngine> {
    return await orPending(startBuiltEngine(gameData));
}

/** The same as a page has it, for its worker. */
export async function builtEngineForPage(gameData: SimulationGameDataInterface) {
    return await orPending(builtEngine(gameData));
}

async function orPending<Engine>(engine: Promise<Engine>): Promise<Engine> {
    try {
        return await engine;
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
    return trapped(core['calls'], name => names.includes(name) && when()).after;
}

/** The instance that `engine` has, or will play the next room on. */
export function callsOf(engine: RustEngine): EngineCalls {
    return (engine as unknown as { running: EngineCalls }).running;
}

/**
 * The exports of `calls` with a trap in the first call that `traps` says yes to:
 * it is asked of every one, whatever its name, also of those that are new.
 * `asked`: all calls by then. `after`: those that were made after it. `sound`
 * puts the real ones back, for the instance itself is as good as before.
 */
export function trapped(calls: EngineCalls, traps: (name: string) => boolean) {
    const { exports: real, instance } = calls, asked: string[] = [], after: string[] = [];
    let broken = false;
    const exports = new Proxy({}, {
        get(_, name) {
            const value: unknown = Reflect.get(real, name);
            if (typeof value !== 'function') {
                return value;
            }
            return (...args: number[]): unknown => {
                (broken ? after : asked).push(String(name));
                if (broken || traps(String(name))) {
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
    const put = (exports: object, instance: object) => {
        Object.defineProperty(calls, 'exports', { value: exports, configurable: true });
        Object.defineProperty(calls, 'instance', { value: instance, configurable: true });
    };
    put(exports, { exports });
    return { asked, after, trapped: () => broken, sound: () => put(real, instance) };
}
