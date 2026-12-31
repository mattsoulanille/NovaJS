import { engineText } from './frame_message.js';

/**
 * The engine itself broke (a trap: out of memory, or a fault in it), and
 * did not refuse what it was given. What it was at is half done in its
 * memory, so that instance answers with this from then on.
 */
export class EngineBrokenError extends Error {
    constructor(during: string, trap: unknown) {
        const why = trap instanceof Error ? trap.message : String(trap);
        super(`The Rust engine broke down while it loaded ${during} (${why}), and has to be started anew`);
        this.name = 'EngineBrokenError';
    }
}

/**
 * The two loads of the Rust engine (rust/crates/sim_wasm: `load_tables`,
 * `load_room`), on an instance of its wasm. What a room does once it is
 * loaded is not here. Both throw the engine's reason if it refuses, and are
 * done without a trace then; or an EngineBrokenError.
 */
export interface EngineLoader {
    /** The game's tables (game_tables.ts), for every room loaded after. */
    loadTables(bytes: Uint8Array): void;
    /** A room on them (room_text.ts), in place of the one there is. */
    loadRoom(text: string): void;
}

interface LoadExports {
    memory: WebAssembly.Memory;
    alloc(length: number): number;
    dealloc(at: number, length: number): void;
    last_str(): number;
    last_len(): number;
    load_tables(at: number, length: number): number;
    load_room(at: number, length: number): number;
}

export function engineLoader(instance: WebAssembly.Instance): EngineLoader {
    const engine = instance.exports as unknown as LoadExports;
    let broken: EngineBrokenError | undefined;
    /** Why it refused, or undefined. */
    const call = (name: 'load_tables' | 'load_room', bytes: Uint8Array): string | undefined => {
        const at = engine.alloc(bytes.length);
        if (at === 0) {
            return `The Rust engine has no room for ${bytes.length} bytes`;
        }
        new Uint8Array(engine.memory.buffer).set(bytes, at);
        const refused = engine[name](at, bytes.length) !== 0;
        engine.dealloc(at, bytes.length);
        if (!refused) {
            return undefined;
        }
        const why = engine.last_str();
        const length = engine.last_len();
        // (A view made after the calls: each may move the memory.)
        return engineText.decode(new Uint8Array(engine.memory.buffer, why, length));
    };
    const load = (name: 'load_tables' | 'load_room', bytes: Uint8Array) => {
        if (broken) {
            throw broken;
        }
        let refused: string | undefined;
        try {
            refused = call(name, bytes);
        } catch (trap) {
            broken = new EngineBrokenError(name === 'load_tables' ? "the game's data" : 'a room', trap);
            throw broken;
        }
        if (refused !== undefined) {
            throw new Error(refused);
        }
    };
    return {
        loadTables: bytes => load('load_tables', bytes),
        loadRoom: text => load('load_room', new TextEncoder().encode(text)),
    };
}
