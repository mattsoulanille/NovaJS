import type { World } from 'nova_ecs/world';
import { comparingCoreFactory, CoreDifference } from '../rust_engine/comparing_core.js';
import { EngineRefusal, rustCoreFactory, startRustEngine } from '../rust_engine/rust_core.js';
import type { SimulationCoreFactory } from './simulation_core.js';

/** What the page hands to the worker of a system that Rust is to play
 * (client/engine_switch.ts). */
export interface EngineRequest {
    /** Rust alone, or both, compared. */
    readonly kind: 'rust' | 'both';
    readonly module: WebAssembly.Module;
    /** Of /gameData/engineTables.json. */
    readonly tables: Uint8Array;
}

/** The engine's start and the room's loading together end after this. */
export const ENGINE_START_LIMIT_MS = 30_000;

/**
 * What the bridge host makes its core with, or why the standard one is to play:
 * a sentence for the player, without its full stop. Never rejects. In a module
 * of its own so that a check can bundle the worker with other cores in its
 * place (scripts/rust_switch_browser.mjs).
 */
export async function engineCore(request: EngineRequest, world: World,
    makeWorld: () => Promise<World>, onDifference: (difference: CoreDifference) => void,
    limitMs = ENGINE_START_LIMIT_MS):
    Promise<{ makeCore: SimulationCoreFactory } | { makeCore?: undefined, refusal: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const start = async () => {
            const engine = await startRustEngine(request.module, request.tables);
            return request.kind === 'both'
                ? comparingCoreFactory(engine, world, makeWorld, onDifference)
                : rustCoreFactory(engine, world);
        };
        const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new EngineRefusal('The Rust engine did not start in time')),
                limitMs);
        });
        return { makeCore: await Promise.race([start(), late]) };
    } catch (e) {
        console.warn('The Rust engine does not play this system:', e,
            e instanceof EngineRefusal ? e.detail ?? '' : '');
        return { refusal: e instanceof EngineRefusal ? e.message : 'The Rust engine failed to start' };
    } finally {
        clearTimeout(timer);
    }
}
