// The hand-written simd128 kernels against their scalar twins: the same crate
// built twice for wasm, with and without simd128, over the same seeded inputs
// (crates/sim/src/simd_probe.rs); every answer is compared by its bits.
//   node rust/simd_check/check.mjs [scale] [firstSeed]
// scale 1 (default) is some 37 million cases in well under a minute.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const KERNELS = ['js_min', 'js_max', 'boxes_overlap', 'ShiftedBox', 'reaches_in_raw', 'push_poly',
    'world_vertices_soa', 'project_soa', 'strips query_all', 'strips query_one', 'strips query (two spans)',
    'near_index', 'find_collisions', 'hits_near'];
// Per suite of simd_probe.rs `run`: rounds a job, jobs at scale 1.
const SUITES = [[400000, 16], [400000, 16], [60000, 32], [400, 32], [8000, 32], [250, 32]];

if (isMainThread) {
    const [scale = 1, first = 1] = process.argv.slice(2).map(Number);
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const target = path.join(process.env.CARGO_TARGET_DIR ?? '/mnt/data/cargo-target/rust-core', 'simd_check');
    const wasm = [true, false].map(simd => {
        const to = path.join(target, simd ? 'simd' : 'scalar');
        execFileSync('cargo', ['build', '--release', '-q', '--target', 'wasm32-unknown-unknown'], { cwd: dir, stdio: 'inherit',
            env: { ...process.env, CARGO_TARGET_DIR: to, RUSTFLAGS: `-C target-feature=${simd ? '+' : '-'}simd128` } });
        return path.join(to, 'wasm32-unknown-unknown/release/simd_check.wasm');
    });
    const jobs = SUITES.flatMap(([n, count], suite) =>
        Array.from({ length: Math.ceil(count * scale) }, (_, i) => ({ suite, n, seed: first + i })));
    const cases = KERNELS.map(() => 0), bad = KERNELS.map(() => 0), firstBad = [];
    await Promise.all(Array.from({ length: Math.min(12, os.availableParallelism()) }, () => new Promise((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { workerData: wasm });
        const next = () => { const job = jobs.shift(); if (job) w.postMessage(job); else w.terminate().then(resolve); };
        w.on('error', reject);
        w.on('message', r => {
            r.cases.forEach((c, k) => { cases[k] += c; });
            r.bad.forEach((c, k) => { bad[k] += c; });
            if (r.first) firstBad.push(r.first);
            next();
        });
        next();
    })));
    KERNELS.forEach((k, i) => console.log(`${bad[i] || !cases[i] ? 'BAD' : 'ok '} ${k}: ${cases[i]} cases, ${bad[i]} differ`));
    firstBad.slice(0, 10).forEach(f => console.log(f));
    const fine = cases.every(c => c > 0) && bad.every(b => b === 0);
    console.log(fine ? 'SIMD OK' : 'SIMD DIFFERS');
    process.exit(fine ? 0 : 1);
} else {
    const [simd, scalar] = await Promise.all(workerData.map(async f =>
        (await WebAssembly.instantiate(fs.readFileSync(f), {})).instance.exports));
    if (simd.simd() !== 1 || scalar.simd() !== 0) throw new Error('the two builds are not one with and one without simd128');
    parentPort.on('message', ({ suite, n, seed }) => {
        const [a, b] = [simd, scalar].map(e => {
            const len = e.run(seed, suite, n);
            return new BigUint64Array(e.memory.buffer, e.cases(), len);
        });
        const cases = KERNELS.map(() => 0), bad = KERNELS.map(() => 0);
        let first = a.length === b.length ? null : `suite ${suite} seed ${seed}: ${a.length} cases against ${b.length}`;
        if (first) bad[0]++;
        for (let i = 0; i < Math.min(a.length, b.length); i++) {
            const k = Number(b[i] >> 56n);
            cases[k]++;
            if (a[i] !== b[i]) {
                bad[k]++;
                first ??= `suite ${suite} seed ${seed} rounds ${n}: case ${i} (${KERNELS[k]})`;
            }
        }
        parentPort.postMessage({ cases, bad, first });
    });
}
