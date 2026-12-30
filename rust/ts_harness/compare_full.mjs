// node compare_full.mjs <reduced.jsonl> <full.jsonl> [--ignore Prefix.,...]
// --ignore skips traced fields starting with one of the prefixes (a field
// a stage does not have although the full world does, e.g. `Fuel.` before
// the ship stage: ShipFuelProvider is not in their slices).
// Harness check for the slicing (README "Adding a system", step 1): the
// reduced TS world must match the full TS world on every traced entity
// field. Globals (rng, ids) are not compared: the full world runs systems
// outside the slice that draw them (they are compared TS vs Rust instead).
import fs from 'node:fs';
import readline from 'node:readline';
async function* lines(p) {
    const rl = readline.createInterface({ input: fs.createReadStream(p), crlfDelay: Infinity });
    for await (const line of rl) if (line.trim()) yield JSON.parse(line);
}
const [aPath, bPath, ...rest] = process.argv.slice(2);
const ignoreAt = rest.indexOf('--ignore');
const ignore = ignoreAt >= 0 ? rest[ignoreAt + 1].split(',') : [];
const ai = lines(aPath), bi = lines(bPath);
let ticks = 0;
for (;;) {
    const [{ value: a, done: ad }, { value: b, done: bd }] = await Promise.all([ai.next(), bi.next()]);
    if (ad || bd) break;
    const bm = new Map(b.e.map(e => [e.id, e]));
    const am = new Map(a.e.map(e => [e.id, e]));
    for (const ea of a.e) {
        const eb = bm.get(ea.id);
        if (!eb) { console.log(`DIFF tick ${a.tick}: ${ea.id} only in reduced`); process.exit(1); }
        for (const k of Object.keys(ea.f)) {
            if (ignore.some(p => k.startsWith(p))) continue;
            if ((ea.f[k] ?? null) !== (eb.f[k] ?? null)) {
                console.log(`DIFF tick ${a.tick}: ${ea.id} ${k}: reduced=${ea.f[k]} full=${eb.f[k]}`); process.exit(1);
            }
        }
    }
    for (const eb of b.e) if (!am.has(eb.id)) { console.log(`DIFF tick ${a.tick}: ${eb.id} only in full`); process.exit(1); }
    ticks++;
}
console.log(`REDUCED = FULL on traced entity fields: ${ticks} ticks${ignore.length ? ` (ignoring ${ignore.join(', ')})` : ''}`);
