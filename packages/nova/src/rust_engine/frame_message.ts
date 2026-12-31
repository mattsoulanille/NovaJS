/**
 * The message in which the Rust engine tells the display of a frame, on the
 * worker's side: read out of the engine's memory into one buffer, to transfer.
 * What is in it says rust/crates/bridge/src/lib.rs; frame_decoder.ts makes a
 * SimulationFrame of it.
 */
export interface FrameMessage {
    /** u32 [how many nums, ops and shots, 0], then f64 nums, u32 ops, f32 shots. */
    buffer: ArrayBuffer;
    /** The strings that this message is the first to use. */
    strings?: string[];
}

/** Of the wasm's exports (rust/crates/sim_wasm, feature `bridge`) those that
 * the messages need. */
export interface FrameExports {
    memory: WebAssembly.Memory;
    bridge_components(): number;
    last_str(): number;
    last_len(): number;
}

export const HEAD_BYTES = 16;

const decoder = new TextDecoder();

/** (The view is made after the last call: any may move the memory.) */
function textAt(memory: WebAssembly.Memory, address: number, length: number) {
    return decoder.decode(new Uint8Array(memory.buffer, address, length));
}

/** The names of the components, by the number that a message gives them. */
export function componentNames(engine: FrameExports): string[] {
    const address = engine.bridge_components(), length = engine.last_len();
    return textAt(engine.memory, address, length).split(',');
}

/** The message at `out`, what `bridge_encode()` just returned. */
export function copyMessage(engine: FrameExports, out: number): FrameMessage {
    if (out === 0) {
        const address = engine.last_str(), length = engine.last_len();
        throw new Error(`bridge_encode: ${textAt(engine.memory, address, length)}`);
    }
    const memory = engine.memory.buffer;
    const [ops, opsLength, nums, numsLength, shots, shotsLength, strings, stringCount] =
        new Uint32Array(memory, out, 8);
    const buffer = new ArrayBuffer(HEAD_BYTES + numsLength * 8 + (opsLength + shotsLength) * 4);
    new Uint32Array(buffer, 0, 3).set([numsLength, opsLength, shotsLength]);
    let at = HEAD_BYTES;
    new Float64Array(buffer, at, numsLength).set(new Float64Array(memory, nums, numsLength));
    at += numsLength * 8;
    new Uint32Array(buffer, at, opsLength).set(new Uint32Array(memory, ops, opsLength));
    at += opsLength * 4;
    new Float32Array(buffer, at, shotsLength).set(new Float32Array(memory, shots, shotsLength));
    if (stringCount === 0) {
        return { buffer };
    }
    const pairs = new Uint32Array(memory, strings, stringCount * 2);
    const read: string[] = [];
    for (let i = 0; i < pairs.length; i += 2) {
        read.push(textAt(engine.memory, pairs[i], pairs[i + 1]));
    }
    return { buffer, strings: read };
}
