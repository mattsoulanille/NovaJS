import { FrameExports } from './frame_message.js';

/** What the wasm has for a room that is played (rust/crates/sim_wasm, with
 * the feature `bridge`). Those that return 0 or 1 say why in last_str. */
export interface EngineExports extends FrameExports {
    alloc(length: number): number;
    dealloc(at: number, length: number): void;
    snapshot(slot: number): number;
    restore(slot: number): number;
    forget_unused(slot: number): number;
    set_records(at: number, length: number): number;
    apply_as_ts(): number;
    dropped_count(): number;
    step(): number;
    digest(): number;
    entity_count(): number;
    bridge_encode(): number;
    bridge_reset(): void;
    bridge_events(on: number): number;
}

/** The engine did as it should and says no: `message` has its reason. Any
 * other error of a call is the wasm's own, which is broken then. */
export class EngineSaysNo extends Error {
    constructor(why: string) {
        super(why);
        this.name = 'EngineSaysNo';
    }
}

const encoder = new TextEncoder(), decoder = new TextDecoder();

/** Calls of one instance, whose texts come and go through its memory. */
export class EngineCalls {
    readonly exports: EngineExports;

    constructor(readonly instance: WebAssembly.Instance) {
        this.exports = instance.exports as unknown as EngineExports;
    }

    /** (The view is made after the last call: any may move the memory.) */
    private said(at = this.exports.last_str()): string {
        const length = this.exports.last_len();
        return decoder.decode(new Uint8Array(this.exports.memory.buffer, at, length));
    }

    /** `result` of a call that returns 0, or 1 and why. */
    check(result: number) {
        if (result !== 0) {
            throw new EngineSaysNo(this.said());
        }
    }

    /** `call` with `text` in the wasm's memory while it runs. */
    given<Result>(text: string, call: (at: number, length: number) => Result): Result {
        const bytes = encoder.encode(text);
        const at = this.exports.alloc(bytes.length);
        if (at === 0) {
            throw new EngineSaysNo(`no room for ${bytes.length} bytes`);
        }
        new Uint8Array(this.exports.memory.buffer).set(bytes, at);
        const result = call(at, bytes.length);
        this.exports.dealloc(at, bytes.length);
        return result;
    }

    /** The text that the export `name` makes, of `text` if that is given. */
    text(name: string, text?: string): string {
        const make = (this.instance.exports as Record<string, (...args: number[]) => number>)[name]!;
        const at = text === undefined ? make()
            : this.given(text, (from, length) => make(from, length));
        if (at === 0) {
            throw new EngineSaysNo(this.said());
        }
        return this.said(at);
    }
}
