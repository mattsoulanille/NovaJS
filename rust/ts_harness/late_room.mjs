// What late_log.mjs and stale_fuzz.mjs share: a scene's records played in wasm, in logs that change while the room runs.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadWasmEngine } from './wasm_engine.mjs';
import { plainText } from './bundle_text.mjs';

/** The command line: `node <script> <sim_wasm.wasm> <dir>... [options]`; each option is a number, or true for a flag. */
export function command(defaults) {
    const opts = { ...defaults, seed: 1, jobs: 4 }, plain = [], args = process.argv.slice(2);
    for (let k = 0; k < args.length; k++) {
        const name = args[k].startsWith('--') && args[k].slice(2);
        if (!name) plain.push(args[k]);
        else if (!(name in opts)) throw new Error(`${args[k]}?`);
        else opts[name] = typeof opts[name] === 'boolean' ? true : Number(args[++k]);
    }
    const [wasm, ...dirs] = plain;
    if (!dirs.length || Object.values(opts).some(Number.isNaN)) throw new Error('node <script> <sim_wasm.wasm> <dir with bundle.json and inputs.json>... [options]');
    return { wasm, dirs, opts };
}

/** `one(dir)`, which returns a line or throws, of the command's one directory; of several, each in a process of its own, `jobs` at once. Exits. */
export async function each({ wasm, dirs, opts }, one) {
    if (dirs.length === 1) {
        try {
            console.log(await one(dirs[0]));
        } catch (e) {
            console.log(`FAILED ${path.basename(dirs[0])}, seed ${opts.seed}: ${e.message}`);
            process.exit(1);
        }
        process.exit(0);
    }
    const options = Object.entries(opts).flatMap(([k, v]) => v === true ? [`--${k}`] : v === false ? [] : [`--${k}`, String(v)]);
    const rest = [...dirs];
    let bad = 0;
    await Promise.all(Array.from({ length: opts.jobs }, async () => {
        while (rest.length) await new Promise(done => spawn(process.execPath, [process.argv[1], wasm, rest.shift(), ...options], { stdio: 'inherit' })
            .on('close', status => { bad += status !== 0; done(); }));
    }));
    console.log(bad ? `${bad} of ${dirs.length} FAILED` : `ALL OK: ${dirs.length} rooms`);
    process.exit(bad ? 1 : 0);
}

/** Draws from 0 to 1. */
export function draws(seed) {
    let a = seed >>> 0;
    return () => {
        a = a + 0x6D2B79F5 >>> 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const sha = (...text) => text.reduce((h, t) => h.update(t), createHash('sha1')).digest('hex');

/** The recorded room in `dir`; `engine(records)` is a wasm room of its own that has begun with a log of these. */
export function recorded(wasmFile, dir) {
    const [bundle, inputs] = ['bundle.json', 'inputs.json'].map(f => fs.readFileSync(path.join(dir, f), 'utf8')), log = JSON.parse(inputs);
    const wasm = fs.readFileSync(wasmFile);
    // (Each record's text is made once: a long log is loaded thousands of times.)
    const written = new Map((log.records ?? []).map(r => [r, plainText(r)])), head = plainText({ ships: log.ships, frames: [] }).slice(0, -1);
    const text = records => `${head},"records":[${records.map(r => written.get(r)).join()}]}`;
    return {
        records: log.records ?? [],
        ticks: log.frames.length,
        async engine(records) {
            const e = await loadWasmEngine(wasm);
            e.loadBundle(bundle);
            e.loadInputs(text(records));
            return {
                ...e,
                load: records => e.loadInputs(text(records)),
                /** Tick `t`: inputs, `between`, step. What became of it. (A peer that cannot apply them steps on without, always alike.) */
                tick(t, between = () => { }) {
                    if (log.ships.length) e.applyFrame(log.frames[t]);
                    const said = e.exports.apply_player_records(t) ? `stuck: ${e.why()}` : JSON.stringify(e.dropped());
                    between();
                    return said + (e.exports.step() ? ` void: ${e.why()}` : '');
                },
                /** The state at frame `t`. */
                seen: t => ({ trace: sha(e.traceLine(t)), digest: sha(e.digestLine(t)), state: sha(e.stateByName()) }),
            };
        },
    };
}
