import 'jasmine';
import { EngineBrokenError, engineLoader } from './engine_loader.js';

/** The exports of the wasm that a load uses, as rust/crates/sim_wasm has them. */
function fakeEngine(load: () => number, says = 'wëap x is odd') {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const why = new TextEncoder().encode(says);
    new Uint8Array(memory.buffer).set(why, 100);
    const held = new Set<number>();
    const exports = {
        memory, last_str: () => 100, last_len: () => why.length,
        alloc: (length: number) => {
            if (length > 1000) {
                return 0;
            }
            held.add(200);
            return 200;
        },
        dealloc: (at: number) => { held.delete(at); },
        load_tables: load, load_room: load,
    };
    return { held, loader: engineLoader({ exports } as unknown as WebAssembly.Instance) };
}

describe("the Rust engine's loader", () => {
    it('gives its reason if it refuses, and can go on', () => {
        let refuse = 1;
        const { loader, held } = fakeEngine(() => refuse);
        expect(() => loader.loadRoom('{}')).toThrowError('wëap x is odd');
        expect(held.size).toBe(0);
        expect(() => loader.loadRoom('x'.repeat(2000))).toThrowError(/no room for 2000 bytes/);
        refuse = 0;
        expect(() => loader.loadRoom('{}')).not.toThrow();
        expect(held.size).toBe(0);
    });

    it('gives it whole, also if it begins with a byte order mark', () => {
        const { loader } = fakeEngine(() => 1, '\uFEFFann is odd');
        expect(() => loader.loadRoom('{}')).toThrowError('\uFEFFann is odd');
    });

    it('says in words that the engine broke down, and from then on nothing else', () => {
        let calls = 0;
        const { loader } = fakeEngine(() => {
            calls++;
            throw new WebAssembly.RuntimeError('unreachable');
        });
        const why = "The Rust engine broke down while it loaded the game's data (unreachable), and has to be started anew";
        expect(() => loader.loadTables(new Uint8Array(3))).toThrowError(EngineBrokenError, why);
        expect(() => loader.loadRoom('{}')).toThrowError(EngineBrokenError, why);
        expect(calls).toBe(1);
    });
});
