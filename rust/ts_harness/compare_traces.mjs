// node compare_traces.mjs <a.jsonl> <b.jsonl> [--max N]
// Reports the FIRST divergent tick, entity and field (numbers are compared as
// f64 bit patterns, so this is bit-exact, but for a NaN's), or "PARITY OK".
// A field absent on one side compares equal to null on the other (TS writes
// null for an absent component; Rust omits it).
import fs from 'node:fs';
import readline from 'node:readline';

function f64(hex) {
    const b = new BigUint64Array([BigInt('0x' + hex)]);
    return new Float64Array(b.buffer)[0];
}
const show = v => (typeof v === 'string' && /^[0-9a-f]{16}$/.test(v)) ? `${f64(v)} (0x${v})` : JSON.stringify(v);

/** `text` of a trace with every NaN alike, whatever its bits: a program cannot tell them apart, and the platforms make different ones (as digest.mjs has it). */
export const oneNaN = text => text.replace(/"[7f]ff(?!0{13})[0-9a-f]{13}"/g, '"7ff8000000000000"');

async function* lines(p) {
    const rl = readline.createInterface({ input: fs.createReadStream(p), crlfDelay: Infinity });
    for await (const line of rl) if (line.trim()) yield JSON.parse(oneNaN(line));
}

export async function compareTraces(aPath, bPath, log = console.log) {
    const ai = lines(aPath), bi = lines(bPath);
    let ticks = 0;
    // Coverage: which (kind, field) values ever changed, per side A.
    const firstSeen = new Map(), changed = new Set();
    const note = (k, field, v) => {
        const key = `${k}.${field}`;
        if (!firstSeen.has(key)) firstSeen.set(key, v);
        else if (firstSeen.get(key) !== v) changed.add(key);
    };
    // Entities (of trace A) that disappeared between two ticks, per kind.
    let prevKinds = new Map();
    const removed = {};
    const coverage = () => {
        const never = [...firstSeen.keys()].filter(k => !changed.has(k));
        const gone = Object.entries(removed).map(([k, n]) => `${k} ${n}`).join(', ');
        log(`coverage: ${changed.size}/${firstSeen.size} traced fields changed during the run` +
            `; entities removed: ${gone || 'none'}` +
            (never.length ? `; NEVER changed: ${never.join(', ')}` : ''));
    };
    for (;;) {
        const [{ value: a, done: ad }, { value: b, done: bd }] = await Promise.all([ai.next(), bi.next()]);
        if (ad || bd) {
            if (ad !== bd) { log(`DIVERGED: trace lengths differ after ${ticks} ticks`); return false; }
            log(`PARITY OK: ${ticks} ticks identical`);
            coverage();
            return true;
        }
        const tick = a.tick;
        if (a.tick !== b.tick) { log(`DIVERGED: tick numbering ${a.tick} vs ${b.tick}`); return false; }
        for (const k of new Set([...Object.keys(a.g), ...Object.keys(b.g)])) {
            if (a.g[k] !== b.g[k]) {
                log(`DIVERGED at tick ${tick}: global ${k}: ${show(a.g[k])} vs ${show(b.g[k])}`);
                return false;
            }
        }
        const kinds = new Map(a.e.map(e => [e.id, e.k]));
        for (const [id, k] of prevKinds) if (!kinds.has(id)) removed[k] = (removed[k] ?? 0) + 1;
        prevKinds = kinds;
        const aIds = a.e.map(e => e.id), bIds = b.e.map(e => e.id);
        if (aIds.join('\n') !== bIds.join('\n')) {
            const onlyA = aIds.filter(x => !bIds.includes(x)), onlyB = bIds.filter(x => !aIds.includes(x));
            log(`DIVERGED at tick ${tick}: entity set/order differs; only in A: [${onlyA}] only in B: [${onlyB}]` +
                (onlyA.length + onlyB.length === 0 ? ` (order: A=[${aIds}] B=[${bIds}])` : ''));
            return false;
        }
        for (let i = 0; i < a.e.length; i++) {
            const ea = a.e[i], eb = b.e[i];
            if (ea.k !== eb.k) { log(`DIVERGED at tick ${tick}: ${ea.id} kind ${ea.k} vs ${eb.k}`); return false; }
            for (const k of new Set([...Object.keys(ea.f), ...Object.keys(eb.f)])) {
                const va = ea.f[k] ?? null, vb = eb.f[k] ?? null;
                note(ea.k, k.replace(/\[[^\]]*\]/g, '[*]'), va);
                if (va !== vb) {
                    log(`DIVERGED at tick ${tick}: entity ${ea.id} (${ea.k}) field ${k}: A=${show(va)} B=${show(vb)}`);
                    return false;
                }
            }
        }
        ticks++;
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const ok = await compareTraces(process.argv[2], process.argv[3]);
    process.exit(ok ? 0 : 1);
}
