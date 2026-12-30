// node report.mjs <out/bench> [paramsJson]
// Collects results/*.json, builds.jsonl, parity.jsonl, the wasm files and the
// machine load into results.json and results.md. Exit 1 if any parity check
// or in-bench rollback check failed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';

const [out, paramsArg = '{}'] = process.argv.slice(2);
const readLines = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const results = fs.readdirSync(path.join(out, 'results')).filter(f => f.endsWith('.json')).sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(out, 'results', f), 'utf8')));
const builds = readLines(path.join(out, 'builds.jsonl'));
const parity = readLines(path.join(out, 'parity.jsonl'));
const sh = c => { try { return execSync(c, { encoding: 'utf8' }).trim(); } catch { return undefined; } };

const sizes = {};
const wasmDir = path.join(out, 'wasm');
if (fs.existsSync(wasmDir)) {
    for (const f of fs.readdirSync(wasmDir).filter(f => f.endsWith('.wasm')).sort()) {
        const b = fs.readFileSync(path.join(wasmDir, f));
        sizes[f.replace(/\.wasm$/, '')] = {
            raw: b.length,
            gzip: zlib.gzipSync(b, { level: 9 }).length,
            brotli: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
        };
    }
}

const chrome = results.find(r => r.host === 'chrome-worker');
const env = {
    date: new Date().toISOString(),
    cpu: os.cpus()[0]?.model, cpus: os.cpus().length,
    loadBefore: fs.existsSync(path.join(out, 'load_before.txt')) ? fs.readFileSync(path.join(out, 'load_before.txt'), 'utf8').trim() : undefined,
    loadAfter: fs.existsSync(path.join(out, 'load_after.txt')) ? fs.readFileSync(path.join(out, 'load_after.txt'), 'utf8').trim() : undefined,
    node: process.version, nodeV8: process.versions.v8,
    chrome: chrome?.chrome, chromeV8: chrome?.v8, chromeIsolated: chrome?.crossOriginIsolated,
    chromeTimerResolutionUs: chrome ? chrome.timerResolutionMs * 1000 : undefined,
    governor: fs.existsSync(path.join(out, 'governor.txt')) ? fs.readFileSync(path.join(out, 'governor.txt'), 'utf8').trim() : undefined,
    rustc: sh('rustc --version'), git: sh('git rev-parse HEAD'),
    // The tree as it was when run_all.sh started (it refuses a dirty tree
    // unless BENCH_ALLOW_DIRTY=1; the diff is kept in dirty.diff).
    gitDirty: fs.existsSync(path.join(out, 'dirty.diff')) ? fs.statSync(path.join(out, 'dirty.diff')).size > 0 : !!sh('git status --porcelain -- .'),
    wasmOpt: fs.existsSync(path.join(wasmDir, 'wasm-opt.version')) ? fs.readFileSync(path.join(wasmDir, 'wasm-opt.version'), 'utf8').trim() : undefined,
    params: JSON.parse(paramsArg),
};

const checkFailures = [];
for (const r of results) {
    for (const [name, m] of Object.entries(r.measurements)) {
        if (m.check && m.check !== 'ok') checkFailures.push(`${r.host} ${r.label} ${r.scene} ${name}: ${m.check}`);
    }
}
const parityFailures = parity.filter(p => p.status !== 'ok');

fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ env, sizes, builds, parity, checkFailures, results }, null, 1));

// ---------------------------------------------------------------- markdown
const scenes = [...new Set(results.map(r => r.scene))].sort((a, b) => (parseInt(a.slice(5)) - parseInt(b.slice(5))) || a.localeCompare(b));
const find = (host, label, scene, rep = 1) => results.find(r => r.host === host && r.label === label && r.scene === scene && (r.repeat ?? 1) === rep);
const repeats = Math.max(1, ...results.map(r => r.repeat ?? 1));
const ks = (results[0]?.meta.params.ks) ?? [1, 8, 30, 60];
const f = (v, d = 1) => v === undefined || Number.isNaN(v) ? '–' : v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(d > 0 ? 0 : 1) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
// The headline statistic is the mean (total timed time / reps): it counts
// every GC pause, which a median of single reps skips.
const mean = (r, m) => r?.measurements[m]?.mean;
const med = mean;
const p99 = (r, m) => r?.measurements[m]?.p99;
const x = (a, b) => (a && b) ? (a / b).toFixed(1) + '×' : '–';
const median = v => { const s = [...v].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : undefined; };
/** Speedup of chrome-worker wasm (or `label`) over ts-reduced on measurement m, one ratio per repeat. */
const ratios = (s, m, label = 'wasm') => {
    const out = [];
    for (let rep = 1; rep <= repeats; rep++) {
        const a = mean(find('chrome-worker', 'ts-reduced', s, rep), m), b = mean(find('chrome-worker', label, s, rep), m);
        if (a && b) out.push(a / b);
    }
    return out;
};
const xr = (s, m, label) => { const v = ratios(s, m, label); if (!v.length) return '–'; const c = median(v).toFixed(1) + '×'; return v.length > 1 ? `${c} [${Math.min(...v).toFixed(1)}–${Math.max(...v).toFixed(1)}]` : c; };
const L = [];
const slice = results[0]?.slice;
L.push(`# Rust-core benchmark (${slice ?? '?'} stage)`);
L.push('');
L.push(`${env.date} · ${env.cpu} (${env.cpus} threads, governor ${env.governor ?? '?'}) · load before ${env.loadBefore?.split(' ').slice(0, 3).join(' ')} · after ${env.loadAfter?.split(' ').slice(0, 3).join(' ')}`);
L.push(`Node ${env.node} (V8 ${env.nodeV8}) · ${env.chrome ?? 'no Chrome run'} (V8 ${env.chromeV8 ?? '–'}, worker cross-origin isolated: ${env.chromeIsolated}, timer ${env.chromeTimerResolutionUs?.toFixed(1)} µs) · ${env.rustc} · git ${env.git?.slice(0, 10)}${env.gitDirty ? ' (DIRTY: see dirty.diff)' : ''}`);
L.push(`Params: ${JSON.stringify(env.params)} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: ${repeats}.`);
L.push('');
L.push('## Headline: wasm in Chrome\'s worker vs the reduced TS world in Chrome\'s worker');
L.push('');
L.push('rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.');
L.push('');
L.push('| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |');
L.push('|---|---|---|---|---|---|---|---|---|');
for (const s of scenes) {
    const ts = find('chrome-worker', 'ts-reduced', s), w = find('chrome-worker', 'wasm', s), ws = find('chrome-worker', 'wasm-simd', s);
    for (const k of ks) {
        L.push(`| ${s} | ${k} | ${f(mean(ts, `rollback_k${k}`))} (${f(p99(ts, `rollback_k${k}`))}) | ${f(mean(w, `rollback_k${k}`))} (${f(p99(w, `rollback_k${k}`))}) | **${xr(s, `rollback_k${k}`)}** `
            + `| ${f(mean(ts, `resim_k${k}`))} (${f(p99(ts, `resim_k${k}`))}) | ${f(mean(w, `resim_k${k}`))} (${f(p99(w, `resim_k${k}`))}) | ${xr(s, `resim_k${k}`)} `
            + `| ${f(mean(ws, `rollback_k${k}`))} (${x(mean(ts, `rollback_k${k}`), mean(ws, `rollback_k${k}`))}) |`);
    }
}
L.push('');
if (results.some(r => r.label === 'wasm-own')) {
    L.push('wasm has the tables of the whole game, as a client has them. With only the records the fight itself needs (wasm-own; every figure from before 29 December 2026):');
    L.push('');
    L.push('| scene | K | wasm-own rollback | speedup | wasm / wasm-own |');
    L.push('|---|---|---|---|---|');
    for (const s of scenes) for (const k of ks) {
        const m = `rollback_k${k}`, w = mean(find('chrome-worker', 'wasm', s), m), own = mean(find('chrome-worker', 'wasm-own', s), m);
        L.push(`| ${s} | ${k} | ${f(own)} | ${xr(s, m, 'wasm-own')} | ${w && own ? (w / own).toFixed(2) : '–'} |`);
    }
    L.push('');
}
L.push('Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):');
for (const s of scenes) {
    const cells = ks.map(k => { const v = ratios(s, `rollback_k${k}`); const m = median(v); return `K=${k} ${m ? m.toFixed(1) + '× ' + (m >= 5 ? 'clears' : m >= 3 ? 'band' : 'below') : '–'}`; });
    L.push(`- ${s}: ${cells.join(' · ')}`);
}
L.push('');
const memOf = s => (find('chrome-worker', 'wasm', s) ?? find('node', 'wasm', s))?.meta.memoryBytes ?? 0;
L.push('Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): ' + scenes.map(s => `${s} wasm ${(memOf(s) / 2 ** 20).toFixed(0)} MiB / TS ${((find('node', 'ts-reduced', s)?.heapUsedBytes ?? 0) / 2 ** 20).toFixed(0)} MiB`).join(' · '));
L.push('');
L.push('## Every engine (means, µs; pass 1)');
L.push('');
L.push('Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).');
L.push('');
const cols = ['step', 'snapshot', 'restore_k8', ...ks.map(k => `resim_k${k}`), ...ks.map(k => `rollback_k${k}`)];
L.push(`| scene | host | engine | ${cols.join(' | ')} | resim_k8 vs TS-reduced (same host) |`);
L.push(`|---|---|---|${cols.map(() => '---').join('|')}|---|`);
const order = ['native', 'node', 'chrome-worker'];
for (const s of scenes) {
    const rows = results.filter(r => r.scene === s).sort((a, b) => order.indexOf(a.host) - order.indexOf(b.host) || a.label.localeCompare(b.label));
    for (const r of rows) {
        const tsSame = find(r.host === 'native' ? 'chrome-worker' : r.host, 'ts-reduced', s);
        const vs = r.label === 'ts-reduced' ? '1×' : r.label === 'ts-full' ? 'not comparable' : x(med(tsSame, 'resim_k8'), med(r, 'resim_k8')) + (r.host === 'native' ? ' (vs Chrome TS)' : '');
        L.push(`| ${s} | ${r.host} | ${r.label} | ${cols.map(c => f(med(r, c))).join(' | ')} | ${vs} |`);
    }
}
L.push('');
L.push('## wasm boundary cost (Chrome worker)');
L.push('');
L.push('| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |');
L.push('|---|---|---|---|---|');
for (const s of scenes) {
    for (const r of results.filter(r => r.scene === s && r.host === 'chrome-worker' && r.engine === 'wasm')) {
        const extra = (med(r, 'resim_k30_display_each') - med(r, 'resim_k30')) / 30;
        L.push(`| ${s} | ${r.label} | ${f(med(r, 'apply'))} | ${f(med(r, 'display'))} | ${f(extra)} |`);
    }
}
L.push('');
L.push('## TS garbage collection during the timed regions');
L.push('');
L.push('| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |');
L.push('|---|---|---|---|---|---|---|---|');
for (const s of scenes) {
    for (const r of results.filter(r => r.scene === s && r.engine.startsWith('ts'))) {
        for (const m of ['step', 'resim_k8', 'rollback_k8', 'rollback_k30']) {
            const g = r.gc?.[m];
            if (!g) continue;
            L.push(`| ${s} | ${r.host} | ${r.label} | ${m} | ${g.count} | ${g.totalMs.toFixed(1)} | ${g.maxMs.toFixed(2)} | ${(100 * g.totalMs / r.measurements[m].elapsedMs).toFixed(1)}% |`);
        }
    }
}
const rsc = results.filter(r => r.rollbackSimCheck);
if (rsc.length) {
    L.push('');
    L.push('Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol\'s 8 points, K=8, 50 single reps each, vs the protocol\'s Node rollback_k8 (both means; flagged if they differ by more than 20%):');
    for (const r of rsc) {
        const a = r.rollbackSimCheck.mean, b = mean(r, 'rollback_k8');
        const off = Math.abs(a / b - 1) > 0.2;
        L.push(`- ${off ? '**DISAGREES** ' : ''}${r.scene}: rollbackTo ${f(a)} µs (p99 ${f(r.rollbackSimCheck.p99)}) vs rollback_k8 ${f(b)} µs (${((a / b - 1) * 100).toFixed(0)}%)`);
    }
}
L.push('');
L.push('## wasm size and build time');
L.push('');
L.push('| variant | raw | gzip -9 | brotli 11 |');
L.push('|---|---|---|---|');
for (const [v, z] of Object.entries(sizes)) L.push(`| ${v} | ${(z.raw / 1024).toFixed(1)} KiB | ${(z.gzip / 1024).toFixed(1)} KiB | ${(z.brotli / 1024).toFixed(1)} KiB |`);
L.push('');
L.push('| build | RUSTFLAGS | seconds | clean | -j |');
L.push('|---|---|---|---|---|');
for (const b of builds) L.push(`| ${b.variant} (${b.args}) | \`${b.rustflags || '(none)'}\` | ${b.seconds.toFixed(1)} | ${b.clean} | ${b.jobs} |`);
L.push('');
L.push('## Parity');
L.push('');
for (const p of parity) L.push(`- ${p.status === 'ok' ? '' : '**FAIL** '}[${p.host} ${p.variant} ${p.scene}] ${p.line}`);
L.push(`- in-bench rollback checks (state after the last timed resim = straight run): ${checkFailures.length ? '**FAILED**: ' + checkFailures.join('; ') : `all ok (${results.reduce((a, r) => a + Object.values(r.measurements).filter(m => m.check).length, 0)} checks)`}`);
fs.writeFileSync(path.join(out, 'results.md'), L.join('\n') + '\n');
process.exit(checkFailures.length || parityFailures.length ? 1 : 0);
