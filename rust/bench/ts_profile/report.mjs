// node report.mjs <outDir> <name>... [--top 25] [--phase rollback60]
// Per-system table (markdown) of run_full.sh / profile_scene.mjs results
// (<name>.timed.json, <name>.pairs.json): µs per resimulated tick, and the
// share of systems ported to Rust or not. Prints
// aggregates only: no record names.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv.splice(i, 2)[1]; };
const top = Number(opt('top', 25)), phaseName = opt('phase', 'rollback60');
const [dir, ...names] = argv;
const read = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : undefined;
// Ported or not: PROGRESS.md's checklist of the full world's systems.
const progress = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../PROGRESS.md'), 'utf8');
const ported = new Set([...progress.matchAll(/^- \[x\] (\S+)/gm)].map(m => m[1]));
const f1 = x => x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);

const cols = names.map(name => {
    const p = read(path.join(dir, `${name}.timed.json`)).phases[phaseName];
    const q = read(path.join(dir, `${name}.pairs.json`))?.phases[phaseName];
    const us = new Map(Object.entries(p.systems).map(([k, v]) => [k, 1000 * v.ms / p.ticks]));
    const sum = keep => [...us].filter(([k]) => keep(k)).reduce((a, [, v]) => a + v, 0);
    return { name, p, q, us, all: sum(() => true), in: sum(k => ported.has(k)), out: sum(k => !ported.has(k)) };
});
const row = (label, f) => console.log(`| ${label} | ${cols.map(f).join(' | ')} |`);
const per = (c, key) => f1(1000 * c.p[key] / c.p.ticks);
console.log(`${phaseName}, µs per resimulated tick (means, GC pauses included)\n`);
row('', c => c.name);
console.log(`|---|${cols.map(() => '---|').join('')}`);
row('ticks timed', c => c.p.ticks);
row('**whole rollback**', c => per(c, 'wallMs'));
row('restore (spread over the ticks)', c => per(c, 'restoreMs'));
row('snapshot', c => per(c, 'snapshotMs'));
row('inputs', c => per(c, 'inputsMs'));
row('step', c => per(c, 'stepMs'));
row('systems, sum', c => f1(c.all));
row('systems ported to Rust', c => `${f1(c.in)} (${(100 * c.in / c.all).toFixed(1)}%)`);
row('systems not ported', c => `${f1(c.out)} (${(100 * c.out / c.all).toFixed(1)}%)`);
row('entities', c => f1(c.p.entities / c.p.ticks));
for (const k of ['ship', 'projectile', ...['unguided', 'guided', 'turret', 'pointDefense', 'rocket', 'frontQuadrant', 'rearQuadrant'].map(g => `${g} shot`), 'beam', 'blast', 'asteroid', 'debris', 'planet', 'other']) {
    if (cols.some(c => c.q?.kinds[k])) row(`— ${k}`, c => c.q ? f1((c.q.kinds[k] ?? 0) / c.q.ticks) : '');
}
row('grid candidates', c => c.q ? f1(c.q.pairs.candidates / c.q.ticks) : '');
row('pairs with overlapping boxes', c => c.q ? f1(c.q.pairs.boxPairs / c.q.ticks) : '');
row('pairs reported', c => c.q ? f1(c.q.pairs.reported / c.q.ticks) : '');

for (const [title, keep] of [['Ported systems', k => ported.has(k)], ['Systems not ported', k => !ported.has(k)]]) {
    const list = [...new Set(cols.flatMap(c => [...c.us.keys()]))].filter(keep);
    const max = k => Math.max(...cols.map(c => (c.us.get(k) ?? 0) / c.all));
    list.sort((a, b) => max(b) - max(a));
    console.log(`\n| ${title} | ${names.map(n => `${n} |`).join(' ')}\n|---|${cols.map(() => '---|').join('')}`);
    for (const k of list.slice(0, top)) {
        row(k, c => c.us.has(k) ? `${f1(c.us.get(k))} (${(100 * c.us.get(k) / c.all).toFixed(1)}%)` : '');
    }
    const rest = list.slice(top);
    row(`${rest.length} others`, c => f1(rest.reduce((a, k) => a + (c.us.get(k) ?? 0), 0)));
}
