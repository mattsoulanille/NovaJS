/**
 * The two loads of the Rust engine (rust/crates/sim_wasm: `load_tables`,
 * `load_room`), on an instance of its wasm. What a room does once it is
 * loaded is not here.
 */
export interface EngineLoader {
    /** The game's tables (game_tables.ts), for every room loaded after. Throws the engine's reason. */
    loadTables(bytes: Uint8Array): void;
    /** A room on them (room_text.ts), in place of the one there is. Throws the engine's reason. */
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
    const load = (name: 'load_tables' | 'load_room', bytes: Uint8Array) => {
        const at = engine.alloc(bytes.length);
        if (at === 0) {
            throw new Error(`The Rust engine has no room for ${bytes.length} bytes`);
        }
        new Uint8Array(engine.memory.buffer).set(bytes, at);
        const refused = engine[name](at, bytes.length) !== 0;
        engine.dealloc(at, bytes.length);
        if (refused) {
            const why = engine.last_str();
            const length = engine.last_len();
            // (A view made after the calls: each may move the memory.)
            throw new Error(new TextDecoder().decode(
                new Uint8Array(engine.memory.buffer, why, length)));
        }
    };
    return {
        loadTables: bytes => load('load_tables', bytes),
        loadRoom: text => load('load_room', new TextEncoder().encode(text)),
    };
}
