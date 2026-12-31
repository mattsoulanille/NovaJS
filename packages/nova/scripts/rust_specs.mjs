#!/usr/bin/env node
/**
 * The specs of the room that drive a bridge host, on the Rust engine: every
 * file that makes its host with newHost (src/communication/host_for_specs.ts,
 * which says what each way is).
 *
 *   npx turbo run build --filter=nova && npm run build:rust     (in packages/nova)
 *   node scripts/rust_specs.mjs [--way both|replay] [--jobs 6] [--out <dir>] [part of a file's name ...]
 *
 * It fails if a spec fails that CANNOT does not name, and if one of CANNOT
 * passes: then it can, and its line goes.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const NOVA = path.resolve(import.meta.dirname, '..');
const BY_HAND = 'it changes the world of its own accord, which no engine is told of';
const NO_CLIENT = 'no client sends such a ship: ';

/** [file, a part of the spec's name, the ways it can't be run, why] */
const CANNOT = [
    ['spawn_bits_integration', 'single player (no relay)', ['both'],
        'without a room the host takes the standard engine alone'],
    ['ship_paint_bomb_rollback', '', ['both', 'replay'],
        'its game data (MockGameData) has no systems, of which the engine needs the room\'s'],
    ['room_archive', 'steps only to the settled tick', ['both'],
        'it reads the world out of the TypeScript core itself'],
    ['captured_fleet', 'whose player\'s ship is still to come', ['both'], BY_HAND],
    ['input_room_integration', 'detects a desync and the diverged peer resyncs', ['both'], BY_HAND],
    ['input_room_integration', 'converges two peers exchanging only input records', ['both', 'replay'],
        'its ship has a secondary weapon selected that the data does not have: Rust refuses it'],
    ['gate_bridge_insert', '', ['both', 'replay'],
        NO_CLIENT + 'one that comes through a gate, and is nobody\'s'],
    ['reconnect_reentry', 'returns the fleet un-destroyed', ['both'], BY_HAND],
    ['reconnect_reentry', 'takes the references inside the fleet along', ['both'], BY_HAND],
    ['reconnect_reentry', 'on the same timeline puts the prize back under its own id', ['both'], BY_HAND],
    ['reconnect_reentry', 're-enters on a refusal of an entity it holds under a stale id', ['both'], BY_HAND],
    ['reconnect_reentry', 'shows the client one copy, and books nothing lost', ['both', 'replay'],
        NO_CLIENT + 'a bay\'s fighter that has only half of what makes it one'],
    ['reconnect_reentry', 'leaves the timers of a fleet the same room takes back', ['both', 'replay'],
        NO_CLIENT + 'an escort that has an AggressionComponent, which only pilots\' ships get'],
];

let ways = ['both', 'replay'], jobs = 6, out;
const names = [];
const args = process.argv.slice(2);
while (args.length) {
    const arg = args.shift();
    if (arg === '--way') {
        ways = [args.shift()];
    } else if (arg === '--jobs') {
        jobs = Number(args.shift());
    } else if (arg === '--out') {
        out = path.resolve(args.shift());
    } else {
        names.push(arg);
    }
}
out ??= await fs.mkdtemp(path.join(os.tmpdir(), 'rust-specs-'));
await fs.mkdir(out, { recursive: true });

const files = [];
for (const file of await fs.readdir(path.join(NOVA, 'src'), { recursive: true })) {
    if (file.endsWith('_test.ts') && (!names.length || names.some(name => file.includes(name)))
        && /\bawait newHost\(/.test(await fs.readFile(path.join(NOVA, 'src', file), 'utf8'))) {
        files.push(file);
    }
}
if (!files.length) {
    throw new Error('no such spec');
}

/** The files of which one takes most of the time go in parts, by the names of
 * their specs: [file, the pattern of the names]. */
const PARTS = {
    reconnect_reentry: ['#499', '#501', '^(?!.*(#499|#501))'],
    late_inputs: ['^the settle window (holds|leaves)', '^the settle window (?!holds|leaves)',
        '^with direct', '^(?!the settle window|with direct)'],
};

const sums = {};
/** Those that failed, to be run again. */
const again = [];
async function run(way, file, part, alone) {
    const name = path.basename(file, '_test.ts');
    const at = path.join(out, `${way}.${name}${part === undefined ? '' : `.${PARTS[name].indexOf(part)}`}${alone ? '.alone' : ''}`);
    await fs.rm(`${at}.report`, { force: true });
    const log = await fs.open(`${at}.log`, 'w');
    const code = await new Promise(resolve => spawn(process.execPath, [
        '--max-old-space-size=4000', path.join(NOVA, '../../node_modules/jasmine/bin/jasmine.js'),
        '--config=jasmine.json', ...part === undefined ? [] : [`--filter=${part}`],
        path.join('dist/src', file.replace(/\.ts$/, '.js'))], {
        cwd: NOVA, stdio: ['ignore', log.fd, log.fd], timeout: 600_000,
        env: { ...process.env, NOVA_SPEC_CORE: way, NOVA_SPEC_REPORT: `${at}.report` },
    }).on('close', resolve));
    await log.close();
    const rows = (await fs.readFile(`${at}.report`, 'utf8').catch(() => ''))
        .split('\n').filter(Boolean).map(row => JSON.parse(row));
    const cannot = CANNOT.filter(([of, , ofWays]) => of === name && ofWays.includes(way));
    const sum = sums[way] ??= { passed: 0, listed: 0, alike: 0, played: 0, step: 0, notReplayed: {} };
    const wrong = [];
    let done = 0;
    for (const { spec, what, why, step } of rows) {
        const listed = cannot.find(([, part]) => spec.includes(part));
        if (what === 'passed') {
            done++;
            sum.passed++;
            if (listed) {
                wrong.push(`${spec}: passes, and is listed as one that cannot`);
            }
        } else if (what === 'failed') {
            done++;
            if (listed) {
                sum.listed++;
            } else {
                wrong.push(`${spec}: failed`);
            }
        } else if (what === 'alike' || what === 'played') {
            sum[what]++;
            sum.step += step ?? 0;
        } else if (what === 'not replayed') {
            sum.notReplayed[why] = (sum.notReplayed[why] ?? 0) + 1;
        }
    }
    // (A process that died, or never came to its specs, is no success.)
    if (!done || code !== 0 && !rows.some(({ what }) => what === 'failed')) {
        wrong.push(`${done} specs done, and exit ${code}`);
    }
    if (wrong.length) {
        again.push([way, file, part]);
    }
    console.log(`${wrong.length ? 'FAILED' : 'ok'} ${way} ${name}${part === undefined ? '' : ` ${part}`}: ${done} specs`
        + wrong.map(line => `\n    ${line}\n        ${at}.log`).join(''));
}

const all = ways.flatMap(way => files.flatMap(file =>
    (PARTS[path.basename(file, '_test.ts')] ?? [undefined]).map(part => [way, file, part])));
// (The longest first.)
all.sort(([, a, part], [, b]) => (part || /late_inputs/.test(a) ? 0 : 1) - (/late_inputs|reconnect_re/.test(b) ? 0 : 1));
await Promise.all(Array.from({ length: jobs }, async () => {
    for (let next = all.shift(); next; next = all.shift()) {
        await run(...next);
    }
}));
// (The rooms of late_inputs_test go on by the clock while a player joins, which
// takes longer on a busy machine: such a one passes alone. It is said.)
const first = again.splice(0);
for (const one of first) {
    console.log('once more, alone:');
    await run(...one, true);
}
const failed = again.length;
console.log('those that cannot:');
for (const [file, part, of, why] of CANNOT.filter(([file, , of]) =>
    files.some(name => name.includes(file)) && of.some(way => ways.includes(way)))) {
    console.log(`    ${file}${part && `: ${part}`} (${of.join(', ')}): ${why}`);
}
for (const [way, sum] of Object.entries(sums)) {
    console.log(way, JSON.stringify(sum));
}
console.log(failed ? `${failed} FAILED (${out})`
    : `ok${first.length ? `, but ${first.length} only when run alone` : ''}`);
process.exitCode = failed ? 1 : 0;
