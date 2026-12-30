// load_cost.rs for a wasm build: node load_cost.mjs <sim_wasm.wasm> <loads> <bundle.json>...
// Prints, per bundle: name, first load, median of the loads after it (ms).
// (The copy of the text into the wasm memory is part of the load.)
// On two cores or more, and with 25 loads: V8 compiles what is hot on another thread, for longer than the first few loads take. On one
// pinned core that is done while a load's clock runs, and the median of 6 loads is then of the compiler.
import fs from 'node:fs';
import os from 'node:os';
import { loadWasmEngine } from '../ts_harness/wasm_engine.mjs';

const [wasm, n, ...files] = process.argv.slice(2);
const loads = Number(n), bytes = fs.readFileSync(wasm);
if (!(loads >= 25) || os.availableParallelism() < 2) console.error(`load_cost.mjs: ${loads} loads on ${os.availableParallelism()} core(s): "later" is measured over 25 on two`);
for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const engine = await loadWasmEngine(bytes);
    const ms = [];
    for (let i = 0; i <= loads; i++) {
        const t = performance.now();
        engine.loadBundle(text);
        ms.push(performance.now() - t);
    }
    const first = ms.shift();
    console.log(`${file}\t${first}\t${ms.sort((a, b) => a - b)[loads >> 1]}`);
}
