// Loads the raw-ABI wasm build of the slice (crates/sim_wasm) in Node or a
// worker. Shared by the parity runner and the benchmarks.
// `wasm`: its bytes, or the module made of them (`WebAssembly.compile`): engines of one module share what V8 has compiled.
export async function loadWasmEngine(wasm) {
    const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(wasm);
    const instance = await WebAssembly.instantiate(module, {});
    const x = instance.exports;
    const enc = new TextEncoder(), dec = new TextDecoder();
    const u8 = () => new Uint8Array(x.memory.buffer);
    // The text of `n` bytes at `p`. (Any call may move the memory: the view is made after the last of them.)
    const textAt = (p, n) => dec.decode(u8().subarray(p, p + n));
    const lastStr = () => textAt(x.last_str(), x.last_len());
    function passString(s) {
        const bytes = enc.encode(s);
        const ptr = x.alloc(bytes.length);
        if (ptr === 0 && bytes.length) throw new Error(`no room for ${bytes.length} bytes`);
        u8().set(bytes, ptr);
        return [ptr, bytes.length];
    }
    // What a call could not do: 1, and why in last_str.
    const checked = (name, ...args) => { if (x[name](...args) !== 0) throw new Error(`${name}: ${lastStr()}`); };
    // The text that a call makes; 0 is no address, but a refusal.
    const textOf = (name, ...args) => {
        const p = x[name](...args);
        if (p === 0) throw new Error(`${name}: ${lastStr()}`);
        return textAt(p, x.last_len());
    };
    const load = (name, text) => {
        const [p, n] = passString(text), r = x[name](p, n);
        x.dealloc(p, n);
        if (r !== 0) throw new Error(`${name}: ${lastStr()}`);
    };
    return {
        exports: x,
        /** What the last call that returned 1 could not do. */
        why: lastStr,
        /** A checked call: `call('restore', 3)` throws where the export returns 1. */
        call: checked,
        /** One tick, whole or not at all; throws if it is void, and the world is as before its inputs. */
        step() { checked('step'); },
        /** For benchmarks: the bare step, without a way back (sim_wasm --features raw_step). */
        rawStep() {
            if (!x.step_raw) throw new Error('this sim_wasm build lacks the raw_step feature');
            checked('raw_steps', 1);
            return () => { if (x.step_raw() !== 0) throw new Error(`step_raw: ${lastStr()}`); };
        },
        loadBundle(text) { load('load_bundle', text); },
        /** The game's tables, for the rooms loaded from now on (bundle_text.mjs `tablesText`, `roomText`). */
        loadTables(text) { load('load_tables', text); },
        /** A room on them, in place of the one that runs. */
        loadRoom(text) { load('load_room', text); },
        /**
         * A bundle without hulls.spriteSheets: every file under `root` (a
         * Nova_Data-shaped directory) goes in as game data and the hull
         * templates are derived from it (sim_wasm feature derive_hulls).
         */
        async loadBundleDeriveHulls(text, root, plugins = true, name = 'load_bundle_derive_hulls') {
            const fs = await import('node:fs');
            const path = await import('node:path');
            const walk = rel => {
                for (const d of fs.readdirSync(path.join(root, rel)).sort()) {
                    const r = rel ? `${rel}/${d}` : d;
                    const full = path.join(root, r);
                    if (fs.statSync(full).isDirectory()) { walk(r); continue; }
                    const pb = enc.encode(r), db = fs.readFileSync(full);
                    const pp = x.alloc(pb.length); u8().set(pb, pp);
                    const dp = x.alloc(db.length); u8().set(db, dp);
                    checked('add_data_file', pp, pb.length, dp, db.length);
                }
            };
            if (!x.add_data_file) throw new Error('this sim_wasm build lacks the derive_hulls feature');
            walk('');
            const [p, n] = passString(text);
            const r = x[name](p, n, plugins ? 1 : 0);
            x.dealloc(p, n);
            if (r !== 0) throw new Error(`${name}: ${lastStr()}`);
        },
        /** The same for the text of the tables. */
        loadTablesDeriveHulls(text, root, plugins) { return this.loadBundleDeriveHulls(text, root, plugins, 'load_tables_derive_hulls'); },
        loadInputs(text) { load('load_inputs', text); },
        /** The inputs that the last applyRecords dropped, rows as `nova_sim run --dropped` writes. */
        dropped() {
            if (!x.dropped_count()) return [];
            return JSON.parse(textOf('dropped'));
        },
        /** The text that the export `name` makes of texts. */
        text(name, ...texts) {
            const held = texts.map(passString);
            try { return textOf(name, ...held.flat()); } finally { held.forEach(([p, n]) => x.dealloc(p, n)); }
        },
        /** The whole-state digest line (sim::digest::digest_line). */
        digestLine: tick => textOf('digest_line', tick),
        traceLine: tick => textOf('trace_line', tick),
        /** A hash of everything a snapshot holds (sim::state). */
        stateHash: () => x.state_hash(),
        /** What it hashes, a line a field. */
        stateText: () => textOf('state_text'),
        /** The same with names in place of their numbers: equal in any two engines whose rooms are. */
        stateByName: () => textOf('state_by_name'),
        /** The first field in which the state is not the one whose stateText is given, or undefined. */
        stateDifference(text) {
            const [p, n] = passString(text);
            const r = x.state_difference(p, n);
            x.dealloc(p, n);
            return r !== 0 ? lastStr() : undefined;
        },
        /** Throws unless each list in the pools has exactly one owner. */
        checkLists(when) {
            if (x.check_lists() !== 0) throw new Error(`${when}: ${lastStr()}`);
        },
        /** How many rows of each table are in use. */
        inUse: () => textOf('in_use'),
        /** 'entity, tab, list' -> whether it is in a pool. */
        listForms() {
            return new Map(textOf('list_forms').split('\n').filter(Boolean)
                .map(l => [l.slice(0, -2), l.endsWith('1')]));
        },
        /** Inputs for one tick, written into wasm memory then applied. */
        applyFrame(frame) {
            // [turn i8, flags u8 (1 thrust, 2 primary, 4 secondary), target i16 LE]
            const p = x.input_buffer();
            if (p === 0) throw new Error(`input_buffer: ${lastStr()}`);
            const view = new DataView(x.memory.buffer, p, frame.length * 4);
            for (let i = 0; i < frame.length; i++) {
                const [turn, thrust, primary, secondary, target] = frame[i];
                view.setInt8(i * 4, turn);
                view.setUint8(i * 4 + 1, (thrust ? 1 : 0) | (primary ? 2 : 0) | (secondary ? 4 : 0));
                view.setInt16(i * 4 + 2, target, true);
            }
            checked('apply_input_buffer');
        },
        /** The loaded log's inputs of tick `t` (0-based). Throws if they are refused. */
        applyRecorded(t) {
            checked('apply_recorded', t + 1);
        },
        /** Its players' records alone, after applyFrame. */
        applyRecords(t) {
            checked('apply_player_records', t);
        },
        /** The per-entity display state (copied out of wasm memory). */
        displayState() {
            const p = x.display_state();
            if (p === 0) throw new Error(`display_state: ${lastStr()}`);
            const n = x.display_len();
            return new Float64Array(x.memory.buffer, p, n).slice();
        },
    };
}
