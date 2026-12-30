// node ratio_report.mjs <runsDir>: the table of node_ratio.sh
// (<scene>.<ts|wasm>.r<k>.json, bench_node.mjs results): medians over rounds of
// each run's mean, the median per-round ratio [min-max], memory with the ring full.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const runs = {};
for (const f of fs.readdirSync(dir).sort()) {
    const m = f.match(/^(.+)\.(ts|wasm)\.r(\d+)\.json$/);
    if (m) ((runs[m[1]] ??= {})[m[2]] ??= []).push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}
const med = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const f = x => x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);
let bad = 0;
console.log('| scene | figure | TS (µs) | wasm (µs) | ratio [min–max over rounds] |\n|---|---|---|---|---|');
for (const [scene, { ts, wasm }] of Object.entries(runs)) {
    for (const r of [...ts, ...wasm]) for (const m of Object.values(r.measurements)) if (m.check && m.check !== 'ok') bad++;
    for (const k of ['step', 'snapshot', 'restore_k60', 'resim_k60', 'rollback_k60']) {
        const a = ts.map(r => r.measurements[k].mean), b = wasm.map(r => r.measurements[k].mean);
        const q = a.map((x, i) => x / b[i]);
        console.log(`| ${scene} | ${k} | ${f(med(a))} | ${f(med(b))} | ${med(q).toFixed(1)}× [${Math.min(...q).toFixed(1)}–${Math.max(...q).toFixed(1)}] |`);
    }
    console.log(`| ${scene} | memory, ring full (MiB) | ${f(med(ts.map(r => r.heapUsedBytes / 2 ** 20)))} | ${f(med(wasm.map(r => r.meta.memoryBytes / 2 ** 20)))} | |`);
}
console.log(bad ? `${bad} ROLLBACK CHECK MISMATCHES` : 'rollback checks: all ok');
process.exit(bad ? 1 : 0);
