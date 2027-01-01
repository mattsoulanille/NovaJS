#!/usr/bin/env node
// Random reconnects: seeds of the spec 'random reconnects'
// (src/communication/reconnect_reentry_test.ts), over real sockets, some at a
// time. Run in packages/nova, built.
//
//   node scripts/reconnect_fuzz.mjs <fromSeed> <toSeed> [--jobs=<at once, 4>]
//        [--repeat=<runs of each seed, 1>] [--dist=<another build, dist>]
//        [--out=<dir for the logs>] [--verbose]
//
// Half the seeds have ships die while the player is offline. Prints what each
// failed run did, and what was wrong at its end. A seed fixes what is done, but
// not when the answers come: --repeat a seed that failed. Exit 1 if any failed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [from, to] = process.argv.slice(2).filter(arg => !arg.startsWith('--')).map(Number);
const args = Object.fromEntries(process.argv.slice(2).filter(arg => arg.startsWith('--'))
    .map(arg => { const [k, v] = arg.slice(2).split('='); return [k, v ?? true]; }));
if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) {
    console.error('usage: node scripts/reconnect_fuzz.mjs <fromSeed> <toSeed> '
        + '[--jobs=] [--repeat=] [--dist=] [--out=] [--verbose]');
    process.exit(2);
}
const jobs = Number(args.jobs ?? 4), repeat = Number(args.repeat ?? 1);
const spec = path.join(args.dist ?? 'dist', 'src/communication/reconnect_reentry_test.js');
const out = args.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'reconnect-fuzz-'));
fs.mkdirSync(out, { recursive: true });

// A process takes up to ten seeds, or one seed's repeats split among the jobs.
const parts = [];
if (from === to) {
    const at = Math.min(jobs, repeat);
    for (let i = 0; i < at; i++) {
        parts.push([from, to, Math.floor(repeat / at) + (i < repeat % at ? 1 : 0)]);
    }
} else {
    for (let seed = from; seed <= to; seed += 10) {
        parts.push([seed, Math.min(seed + 9, to), repeat]);
    }
}

let runs = 0, failed = 0;
async function runPart([first, last, times], index) {
    const log = path.join(out, `${first}-${last}.${index}.log`);
    const file = fs.openSync(log, 'w');
    const code = await new Promise(resolve => spawn('npx',
        ['jasmine', '--config=jasmine.json', spec,
            '--filter=random reconnects'],
        { stdio: ['ignore', file, file], env: { ...process.env,
            RECONNECT_FUZZ_SEEDS: `${first}-${last}`, RECONNECT_FUZZ_REPEAT: String(times) } })
        .on('close', resolve));
    fs.closeSync(file);
    const text = fs.readFileSync(log, 'utf8');
    const results = text.match(/^RESULT .*$/gm) ?? [];
    const bad = results.filter(line => / BAD /.test(line));
    for (const line of args.verbose ? results : bad) { console.log(line); }
    // One that threw or timed out has no result.
    const expected = (last - first + 1) * times;
    const lost = expected - results.length;
    runs += expected;
    failed += bad.length + lost;
    if (lost > 0 || (code !== 0 && bad.length === 0)) {
        failed += lost > 0 ? 0 : 1;
        console.log(`${lost} runs of seeds ${first}-${last} gave no result (exit ${code}):`,
            (text.match(/^\d+\) .*$|^ +(?:Error|Message): ?.*$/gm) ?? []).join(' ').slice(0, 600));
    }
    if (bad.length > 0 || lost > 0 || code !== 0) { console.log(`  see ${log}`); }
}
const queue = [...parts.entries()];
await Promise.all(Array.from({ length: jobs }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
        await runPart(next[1], next[0]);
    }
}));
console.log(`${runs} runs of seeds ${from}-${to}, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
