// The inputs that the engine drops (NO_PANIC.md). A scene lists those of its own:
//   dropped: [{tick, peer, input, seq?, kind, uuid?, because_of?, why, ts?}, ...]
// in the order they are met; `input` is the place in the record, `why` a part of the reason. TypeScript plays the
// scene without them (`withoutDropped`), but for those marked `ts`, which it refuses itself.
//   node ts_harness/dropped.mjs <inputs.json> <file of nova_sim run --dropped, or run_wasm.mjs --dropped>...
// checks that each of the files has those rows and no other; so a scene without a list drops nothing.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const is = (row, r, k) => row.tick === r.tick && row.peer === (r.peerId ?? '') && row.input === k && (row.seq === undefined || row.seq === r.seq);

/** inputs.json's `inputs` as TypeScript plays them. */
export function withoutDropped(inputs) {
    const rows = (inputs.dropped ?? []).filter(d => !d.ts), met = new Set();
    if (!rows.length) return inputs;
    const records = inputs.records.map(r => ({ ...r, inputs: r.inputs.filter((_, k) => {
        const row = rows.find(d => is(d, r, k));
        if (row) met.add(row);
        return !row;
    }) }));
    const none = rows.find(d => !met.has(d));
    if (none) throw new Error(`the scene has no such input: ${JSON.stringify(none)}`);
    return { ...inputs, records };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [inputs, ...files] = process.argv.slice(2);
    const want = JSON.parse(fs.readFileSync(inputs, 'utf8')).dropped ?? [];
    let bad = !files.length;
    for (const f of files) {
        const got = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
        for (let i = 0; i < Math.max(want.length, got.length); i++) {
            const [w, g] = [want[i], got[i]];
            const same = w && g && ['tick', 'peer', 'input', 'kind'].every(k => w[k] === g[k]) && (w.seq === undefined || w.seq === g.seq)
                && ['uuid', 'because_of'].every(k => (w[k] ?? null) === (g[k] ?? null)) && g.why.includes(w.why ?? '');
            if (!same) {
                console.log(`${f}: row ${i}: ${JSON.stringify(g)}, not ${JSON.stringify(w)}`);
                bad = true;
                break;
            }
        }
    }
    if (!bad) console.log(`DROPPED OK: ${want.length} inputs`);
    process.exit(bad ? 1 : 0);
}
