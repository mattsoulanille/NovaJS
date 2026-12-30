// Profiles the reduced TS world's rollback loop:
//   node --cpu-prof --cpu-prof-dir=<dir> profile_ts.mjs <scene.json> <inputs.json> <seed.json> <k> <seconds> [resim|rollback]
// then: node profile_ts.mjs --analyze <file.cpuprofile>
// Uses the unbundled modules (readable function names). The loop is the
// protocol's resim/rollback rep at one point, after a warm-up.
import fs from 'node:fs';

if (process.argv[2] === '--analyze') {
    const prof = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    const byId = new Map(prof.nodes.map(n => [n.id, n]));
    const dt = new Map();
    for (let i = 0; i < prof.samples.length; i++) dt.set(prof.samples[i], (dt.get(prof.samples[i]) ?? 0) + (prof.timeDeltas[i] ?? 0));
    let total = 0;
    const fn = new Map(), file = new Map();
    for (const [id, us] of dt) {
        const n = byId.get(id);
        const cf = n.callFrame;
        const f = cf.url.replace(/.*\/(packages|rust)\//, '$1/').replace(/^file:\/\//, '') || '(native)';
        const k = `${cf.functionName || '(anon)'}  ${f}:${cf.lineNumber + 1}`;
        fn.set(k, (fn.get(k) ?? 0) + us);
        file.set(f, (file.get(f) ?? 0) + us);
        total += us;
    }
    const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(100 * v / total).toFixed(1).padStart(5)}%  ${k}`).join('\n');
    console.log(`self time by function (total ${(total / 1e6).toFixed(2)} s):\n${top(fn, 40)}\n\nby file:\n${top(file, 20)}`);
    process.exit(0);
}

const [scenePath, inputsPath, seedPath, kArg, secArg, kind = 'rollback'] = process.argv.slice(2);
const { makeTsAdapter } = await import('./ts_engine.mjs');
const { pointTicks, DEFAULT_PARAMS } = await import('./protocol.mjs');
const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
const frames = JSON.parse(fs.readFileSync(inputsPath, 'utf8')).frames;
const a = await makeTsAdapter(scene, frames, 'reduced', JSON.parse(fs.readFileSync(seedPath, 'utf8')));
const k = Number(kArg);
const points = pointTicks(frames.length, DEFAULT_PARAMS);
a.restore(0);
for (let t = 0; t < frames.length; t++) {
    a.apply(t); a.step();
    const i = points.indexOf(t + 1);
    if (i >= 0) a.snapshot(1 + i);
}
let reps = 0;
const end = performance.now() + Number(secArg) * 1000;
while (performance.now() < end) {
    const i = reps++ % points.length;
    a.restore(1 + i);
    for (let t = points[i]; t < points[i] + k; t++) {
        a.apply(t); a.step();
        if (kind === 'rollback') a.ringSnapshot();
    }
}
console.log(`${kind} K=${k}: ${reps} reps`);
process.exit(0);
