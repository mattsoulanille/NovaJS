// The tables of bench/last.sh: node bench/last_table.mjs <rows.tsv> [--out <file of windows>] [--public]
// A figure is the median over the rounds, with the lowest and the highest. A row counts only if its room was TS's. --out: lines `<from> <to>`, seconds since 1970: what overlaps one of them is left out,
// and how many rows of each figure that were is told. --public: the made-up rooms alone, for a version that goes into git.
import fs from 'node:fs';

const args = process.argv.slice(2), i = args.indexOf('--out'), out = i < 0 ? [] : fs.readFileSync(args.splice(i, 2)[1], 'utf8').split('\n').filter(l => /^\s*\d/.test(l)).map(l => l.trim().split(/\s+/).map(Number));
const PUBLIC = args.includes('--public') && args.splice(args.indexOf('--public'), 1).length > 0, MADE = ['missiles110', 'wings110'];
const [head, ...lines] = fs.readFileSync(args[0], 'utf8').trim().split('\n').map(l => l.split('\t'));
const rows = lines.map(l => Object.fromEntries(head.map((h, k) => [h, l[k]]))).filter(r => !PUBLIC || MADE.includes(r.room));
const bad = rows.filter(r => r.same !== '1'), hit = rows.filter(r => out.some(([a, b]) => +r.from < b && +r.to > a)), good = rows.filter(r => r.same === '1' && !hit.includes(r));
const table = new Map();
for (const r of good) { const k = [r.part, r.room, r.figure].join('\t'), e = table.get(k) ?? table.set(k, new Map()).get(k); (e.get(r.engine) ?? e.set(r.engine, []).get(r.engine)).push(+r.value); }
const mid = l => { const s = l.toSorted((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; }, num = v => v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toPrecision(3);
const cell = l => l ? `${num(mid(l))} (${num(Math.min(...l))} to ${num(Math.max(...l))}; ${l.length})` : '';
const value = (part, room, figure, engine) => { const l = table.get([part, room, figure].join('\t'))?.get(engine); return l && mid(l); };
for (const part of [...new Set(good.map(r => r.part))]) {
    const engines = [...new Set(good.filter(r => r.part === part).map(r => r.engine))], units = new Map(good.filter(r => r.part === part).map(r => [r.figure, r.unit])), two = engines.includes('ts') && engines.includes('rust');
    console.log(`\n## ${part}\n\nMedian (lowest to highest; samples).\n\n| Room | Figure | ${engines.join(' | ')} |${two ? ' ts / rust |' : ''}\n|---|---|${engines.map(() => '---|').join('')}${two ? '---|' : ''}`);
    for (const [k, by] of table) {
        const [p, room, figure] = k.split('\t');
        if (p !== part || / mean$/.test(figure)) continue;
        const [ts, rust] = ['ts', 'rust'].map(e => by.get(e) && mid(by.get(e)));
        console.log(`| ${room} | ${figure}, ${units.get(figure)} | ${engines.map(e => cell(by.get(e))).join(' | ')} |${two ? ` ${ts && rust ? `${(ts / rust).toFixed(1)}x` : ''} |` : ''}`);
    }
}
// What a late key costs the player: the rollback, in frames.
const hitches = [...table.keys()].map(k => k.split('\t')).filter(([, , f]) => /^rollback_k\d+$/.test(f));
if (hitches.length) {
    console.log('\n## How large a hitch is\n\nA rollback of so many steps, in parts of a frame of 16.7 ms: the median, and in brackets the 95th in a hundred. A frame has its own step and picture to make beside it.\n\n| Room | Steps | TypeScript | Rust |\n|---|---|---|---|');
    for (const [part, room, figure] of hitches) {
        const of = e => { const [m, p] = [figure, `${figure}, p95`].map(f => value(part, room, f, e)); return m === undefined ? '' : `${(m / 16667 * 100).toFixed(1)}% (${(p / 16667 * 100).toFixed(1)}%)`; };
        console.log(`| ${room} | ${figure.slice(10)} | ${of('ts')} | ${of('rust')} |`);
    }
}
console.log(`\n${good.length} figures counted${out.length ? `, ${hit.length} left out for ${out.length} disturbed windows` : ''}.`);
if (bad.length) { console.log(`NOT AS TS, and not counted: ${[...new Set(bad.map(r => `${r.part} ${r.room} ${r.engine}, round ${r.round}`))].join('; ')}`); process.exit(1); }
