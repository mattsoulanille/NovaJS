// Aggregates rust/bench/quick_native.sh runs:
//   node quick_report.mjs <outDir> <rounds> <flagPct> [compare.tsv]
// Reads <outDir>/runs/<label>.<workload>.<scene>.r<k>.json (bench_native
// results) and runs/mem.tsv; writes <outDir>/results.tsv (one line per
// build, workload and scene: the median over rounds of each figure's mean,
// and its spread) and prints a table. With a compare file, every figure
// more than flagPct percent worse than the same (workload, scene) line
// there is flagged; with several builds in one run, each later build is
// also compared against the first.
import fs from 'node:fs';
import path from 'node:path';

const [outDir, roundsArg, flagArg, compare] = process.argv.slice(2);
const rounds = Number(roundsArg);
const flagPct = Number(flagArg);
const FIGS = [['step', 'step'], ['snapshot', 'snapshot'], ['restore', 'restore_k60'],
    ['rollback_k60', 'rollback_k60'], ['resim_k60', 'resim_k60']];

const runs = new Map(); // key label|wl|scene -> {fig: [means]}
for (const f of fs.readdirSync(path.join(outDir, 'runs'))) {
    const m = f.match(/^(.+)\.([^.]+)\.([^.]+)\.r(\d+)\.json$/);
    if (!m) continue;
    const [, label, wl, scene] = m;
    const r = JSON.parse(fs.readFileSync(path.join(outDir, 'runs', f), 'utf8'));
    const key = `${label}|${wl}|${scene}`;
    if (!runs.has(key)) runs.set(key, { label, wl, scene, figs: {}, checks: [] });
    const e = runs.get(key);
    for (const [name, meas] of FIGS) {
        const x = r.measurements[meas];
        if (!x) throw new Error(`${f}: no ${meas}`);
        (e.figs[name] ??= []).push(x.mean);
        if (x.check) e.checks.push(x.check);
    }
}
const mem = new Map();
const memFile = path.join(outDir, 'runs', 'mem.tsv');
if (fs.existsSync(memFile)) {
    for (const line of fs.readFileSync(memFile, 'utf8').split('\n').filter(Boolean)) {
        const [label, wl, scene, text] = line.split('\t');
        const ring = text.match(/ring total ([\d.]+) MiB/);
        const live = text.match(/live (\d+) KB/);
        mem.set(`${label}|${wl}|${scene}`, { ring: ring ? Number(ring[1]) : NaN, live: live ? Number(live[1]) : NaN });
    }
}

const median = a => { const s = [...a].sort((x, y) => x - y); const n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const order = ['bench10', 'bench50', 'bench50_fire', 'bench110', 'bench200', 'dense50', 'dense110', 'missiles110', 'wings110'];
const rows = [...runs.values()].sort((a, b) => a.wl.localeCompare(b.wl) * -1 || order.indexOf(a.scene) - order.indexOf(b.scene));
const seen = [...new Set(rows.map(r => r.label))];
const labels = (process.env.QUICK_LABELS ?? '').split(' ').filter(l => seen.includes(l));
for (const l of seen) if (!labels.includes(l)) labels.push(l);
let worstSpread = 0;
const figSpread = {};
const header = ['label', 'workload', 'scene', ...FIGS.map(f => f[0] + '_us'), ...FIGS.map(f => f[0] + '_spread_pct'),
    'ring_mib', 'snapshot_kb', 'rounds', 'check'];
const lines = [header.join('\t')];
const table = new Map();
for (const r of rows) {
    const med = {}, spr = {};
    for (const [name] of FIGS) {
        const a = r.figs[name];
        med[name] = median(a);
        spr[name] = 100 * (Math.max(...a) - Math.min(...a)) / med[name];
        worstSpread = Math.max(worstSpread, spr[name]);
        figSpread[name] = Math.max(figSpread[name] ?? 0, spr[name]);
    }
    const m = mem.get(`${r.label}|${r.wl}|${r.scene}`) ?? { ring: NaN, live: NaN };
    const check = r.checks.every(c => c === 'ok') ? 'ok' : r.checks.find(c => c !== 'ok');
    table.set(`${r.label}|${r.wl}|${r.scene}`, { ...med, ring: m.ring });
    lines.push([r.label, r.wl, r.scene, ...FIGS.map(([n]) => med[n].toFixed(3)), ...FIGS.map(([n]) => spr[n].toFixed(1)),
        m.ring.toFixed(1), String(m.live), r.figs.step.length, check].join('\t'));
}
fs.writeFileSync(path.join(outDir, 'results.tsv'), lines.join('\n') + '\n');

const fmt = x => x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);
console.log(`\n${'build'.padEnd(10)} ${'workload'.padEnd(8)} ${'scene'.padEnd(13)} ${FIGS.map(f => f[0].padStart(13)).join('')} ${'ring MiB'.padStart(9)}  check`);
for (const r of rows) {
    const t = table.get(`${r.label}|${r.wl}|${r.scene}`);
    const check = r.checks.every(c => c === 'ok') ? 'ok' : 'MISMATCH';
    console.log(`${r.label.padEnd(10)} ${r.wl.padEnd(8)} ${r.scene.padEnd(13)} ${FIGS.map(([n]) => fmt(t[n]).padStart(13)).join('')} ${fmt(t.ring).padStart(9)}  ${check}`);
}
console.log(`\n(µs; median of ${rounds} rounds; worst run-to-run spread ${worstSpread.toFixed(1)}%: ${FIGS.map(([n]) => `${n} ${figSpread[n].toFixed(1)}%`).join(', ')})`);
console.log(`results: ${path.join(outDir, 'results.tsv')}`);

let flagged = 0;
function compareTo(base, baseName, label) {
    for (const r of rows.filter(x => x.label === label)) {
        const b = base.get(`${r.wl}|${r.scene}`);
        if (!b) continue;
        const t = table.get(`${r.label}|${r.wl}|${r.scene}`);
        const parts = [];
        for (const [n] of [...FIGS, ['ring']]) {
            if (!(b[n] > 0)) continue;
            const pct = 100 * (t[n] - b[n]) / b[n];
            const flag = pct > flagPct ? ' WORSE' : '';
            if (flag) flagged++;
            parts.push(`${n} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%${flag}`);
        }
        console.log(`  ${label} vs ${baseName} ${r.wl}/${r.scene}: ${parts.join(', ')}`);
    }
}
function loadTsv(file) {
    const [h, ...ls] = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => l.split('\t'));
    const out = new Map();
    for (const l of ls) {
        const o = Object.fromEntries(h.map((k, i) => [k, l[i]]));
        const v = {};
        for (const [n] of FIGS) v[n] = Number(o[n + '_us']);
        v.ring = Number(o.ring_mib);
        // a compare file with several builds: its first build's lines
        const key = `${o.workload}|${o.scene}`;
        if (!out.has(key)) out.set(key, v);
    }
    return out;
}
if (labels.length > 1) {
    console.log(`\ncompared with ${labels[0]} (flag: > ${flagPct}% worse)`);
    const base = new Map();
    for (const r of rows.filter(x => x.label === labels[0])) base.set(`${r.wl}|${r.scene}`, table.get(`${r.label}|${r.wl}|${r.scene}`));
    for (const l of labels.slice(1)) compareTo(base, labels[0], l);
}
if (compare) {
    console.log(`\ncompared with ${compare} (flag: > ${flagPct}% worse)`);
    const base = loadTsv(compare);
    for (const l of labels) compareTo(base, path.basename(compare), l);
}
if (flagged) console.log(`\n${flagged} figure(s) more than ${flagPct}% worse`);
if (rows.some(r => !r.checks.every(c => c === 'ok'))) { console.log('ROLLBACK CHECK MISMATCH'); process.exit(1); }
