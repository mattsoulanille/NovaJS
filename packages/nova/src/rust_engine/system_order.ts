import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { makeEmptySimulationWorld } from '../nova_plugin/make_system.js';

/**
 * The systems of the simulation that the Rust engine does without, each with
 * the reason. It runs all others in this build's order and refuses tables
 * that name any other list, so a system that is added, renamed or moved is
 * found at the first load. (That is why this lists what is left out and not
 * what is there: a new system would be dropped in silence.)
 */
const NOT_IN_RUST: ReadonlySet<string> = new Set([
    // Gives an entity that has left back to the pool it came from: the
    // storage of TypeScript's shots, no state of the game.
    'ReturnToQueue',
]);

/** `systemNames` of a simulation world, as the engine's tables say them. */
export function engineSystemOrder(systemNames: readonly string[]): string[] {
    return systemNames.filter(name => !NOT_IN_RUST.has(name));
}

let order: Promise<string[]> | undefined;

/**
 * The system order of this build. It is the same for every system, data set
 * and platform (system_order_test.ts), so it is read once, off a world
 * that has the plugins and nothing else.
 */
export function buildSystemOrder(): Promise<string[]> {
    order ??= (async () => {
        // The plugins read no game data as they are added. If one ever does,
        // it fails here, by name.
        const noData = {
            data: {}, ids: Promise.reject(new Error('A plugin asks for game data as it is added')),
        } as unknown as SimulationGameDataInterface;
        noData.ids.catch(() => { /* Only if somebody asks. */ });
        return engineSystemOrder(
            (await makeEmptySimulationWorld(noData, 'node')).systemNames);
    })();
    return order;
}
