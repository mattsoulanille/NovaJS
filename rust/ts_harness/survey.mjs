#!/usr/bin/env node
// Real client play, recorded and played again in Rust, in one command from a fresh checkout (DESIGN_DERIVE.md section 10):
//   node rust/ts_harness/survey.mjs [--seed N] [--jobs N] [--dir <dir>] [--rooms <dir>] [--only a,b] [--baselines N|all] [--measure]
//
// Builds TS and Rust, records (the netcode fuzz harness, and browser_sessions.mjs, each session at a server of its own),
// replays every room from its start and from --baselines of its baselines (2; `all` takes much longer), plays what loads in wasm, and through the
// rollback checks of parity.sh, native and wasm, where the records a guess went without come late; compares two peers of each room,
// of which the later join from its baselines (two_joiners.mjs); prints the tables.
// Exits with 1 if a room does not match with nothing taken out, if a check fails, or if something of the report's list never
// happened. --measure, until group 2 is built: what Rust refuses is told and is no failure; all else is.
//
// --seed   the fuzz harness's seeds, the rooms' seeds and the pages' draws. Not the browsers' clock: no two recordings are alike,
//          so the rooms are kept in <dir>/rooms, and --rooms <that directory> plays them again without recording
// --only   only these recordings, by the names the logs give them (capture, tour, fuzz-plain, ...): to try one out, never a pass
// --jobs   cores to use (6). A browser session counts as three
// --dir    where all of it goes: rust/out/survey_<seed>
// Needs npm, cargo with the wasm target, and a Chromium (CHROME_PATH). Only the synthetic data set is read.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { LetPass } from './plain_state.mjs';
import { checksOf, pool, run as start } from './rerun.mjs';

const RUST = path.resolve(import.meta.dirname, '..'), ROOT = path.dirname(RUST), NOVA = path.join(ROOT, 'packages/nova'), HARNESS = import.meta.dirname;
const args = process.argv.slice(2);
const option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const SEED = Number(option('--seed', 1)), JOBS = Number(option('--jobs', 6)), DIR = path.resolve(option('--dir', path.join(RUST, 'out', `survey_${SEED}`)));
const BASELINES = option('--baselines', '2'), MEASURE = flag('--measure'), GIVEN = option('--rooms'), ONLY = option('--only')?.split(',');
if (args.length || !Number.isInteger(SEED) || !(JOBS >= 1)) { console.error(`what is ${args.join(' ') || 'that'}? See the head of this file`); process.exit(2); }
const ROOMS = path.resolve(GIVEN ?? path.join(DIR, 'rooms')), LOGS = path.join(DIR, 'logs');
const TARGET = process.env.CARGO_TARGET_DIR ?? '/mnt/data/cargo-target/rust-core';
const NATIVE = path.join(TARGET, 'release/nova_sim'), WASM = path.join(TARGET, 'wasm32-unknown-unknown/release/sim_wasm.wasm');
const began = Date.now(), tell = (...a) => console.error(`[${Math.round((Date.now() - began) / 1000)}s]`, ...a);

const run = (cmd, a, { log, ...more } = {}) => start(cmd, a, { cwd: ROOT, ...more, log: log && path.join(LOGS, log) });
const must = async (what, ...a) => {
    tell(what);
    const { code, text } = await run(...a).done;
    if (code !== 0) { console.error(text.slice(-3000)); console.error(`${what}: ${code}`); process.exit(2); }
};

// ---------------------------------------------------------------- build
for (const d of [LOGS, ROOMS]) fs.mkdirSync(d, { recursive: true });
if (!fs.existsSync(path.join(ROOT, 'node_modules'))) await must('npm ci', 'npm', ['ci']);
// (Always: a build of older sources plays older rules, and says nothing. With nothing changed it takes a moment.
// With a cache of this checkout's own: turbo gives all worktrees of a repository one, and out of it comes a dist that another built, from sources that were not these.)
await must('building the TS packages', 'npx', ['turbo', 'run', 'build', '--cache-dir', path.join(RUST, 'out/turbo_cache')]);
// (After the build, which it checks. With another checkout's packages the recorder is loaded into that one's server, and nothing at all is recorded.)
await import('./own_checkout.mjs');
const cargo = ['build', '--release', '-q', '-j', String(JOBS)], env = { CARGO_TARGET_DIR: TARGET };
await must('building nova_sim', 'cargo', [...cargo, '-p', 'cli'], { cwd: RUST, env });
await must('building sim_wasm', 'cargo', [...cargo, '-p', 'sim_wasm', '--target', 'wasm32-unknown-unknown'], { cwd: RUST, env });

// ---------------------------------------------------------------- record
const PRELOAD = ['--import', path.join(HARNESS, 'record_rooms.mjs')], problems = [];
const recorder = label => ({ NOVA_RECORD_ROOMS: ROOMS, NOVA_RECORD_LABEL: label, NOVA_RECORD_SEED: String(SEED), TMPDIR: DIR });
const fuzz = (mode, n, at) => ({ go: async () => {
    const from = SEED * 1000 + at, seeds = mode === 'cases' ? ['--cases'] : [String(from), String(from + n - 1), ...(mode === 'plain' ? [] : [`--mode=${mode}`])];
    const { code } = await run('node', [...PRELOAD, path.join(NOVA, 'scripts/late_inputs_fuzz.mjs'), ...seeds, `--out=${DIR}/fuzz`], { env: recorder(`fuzz-${mode}`), log: `fuzz-${mode}.log` }).done;
    tell(`recorded fuzz ${mode}: ${code}`);
    if (code !== 0) problems.push(`the fuzz harness fails in TS, mode ${mode}: ${LOGS}/fuzz-${mode}.log`);
} });
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const session = name => ({ weight: 3, go: async () => {
    const port = await freePort(), patched = ['capture', 'offers', 'fate'].includes(name) ? { NOVA_RECORD_PATCHES: path.join(HARNESS, 'play_patches.json') } : {};
    const server = run('node', [...PRELOAD, 'dist/server.js'], { cwd: NOVA, log: `server-${name}.log`,
        env: { ...recorder(`browser-${name}`), ...patched, PORT: String(port), NOVA_DATA_PATH: path.join(NOVA, 'test_fixtures/synthetic') } });
    for (let i = 0; i < 100 && !await fetch(`http://localhost:${port}/`).then(r => r.ok, () => false); i++) await new Promise(r => setTimeout(r, 200));
    const scratch = path.join(DIR, 'play', name);
    // (A folder with a short name: Chromium makes a socket there, whose whole path may have 107 bytes, and else dies at once.)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-'));
    fs.mkdirSync(scratch, { recursive: true });
    const { code } = await run('node', [path.join(HARNESS, 'browser_sessions.mjs'), String(port), scratch, name], { env: { NOVA_RECORD_SEED: String(SEED), TMPDIR: tmp }, log: `session-${name}.log` }).done;
    fs.rmSync(tmp, { recursive: true, force: true });
    // (The server writes the rooms still open as it goes.)
    server.child.kill();
    await server.done;
    tell(`recorded session ${name}: ${code}`);
    if (code !== 0) problems.push(`session ${name} broke off: ${LOGS}/session-${name}.log`);
} });
if (!GIVEN) {
    for (const f of fs.readdirSync(ROOMS)) if (f.endsWith('.room')) fs.rmSync(path.join(ROOMS, f));
    tell(`recording into ${ROOMS}`);
    const all = [...['capture', 'offers', 'fate', 'prize', 'raid', 'work', 'tour'].map(name => [name, session(name)]),
        ...[['cases'], ['plain', 6, 0], ['churn', 4, 100], ['speed', 3, 200], ['resync', 3, 300], ['join', 4, 400], ['twox', 3, 500], ['server', 3, 600]].map(a => [`fuzz-${a[0]}`, fuzz(...a)])];
    await pool(JOBS, all.filter(([name]) => !ONLY || ONLY.includes(name)).map(([, task]) => task));
}

// ---------------------------------------------------------------- replay
const files = fs.readdirSync(ROOMS).filter(f => f.endsWith('.room')).map(f => path.join(ROOMS, f)).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
tell(`replaying ${files.length} rooms`);
const rows = [];
await pool(JOBS, files.map(file => ({ go: async () => {
    const scratch = path.join(DIR, 'replay', path.basename(file, '.room'));
    fs.rmSync(scratch, { recursive: true, force: true });
    const { code, text } = await run('node', [path.join(HARNESS, 'replay_rooms.mjs'), NATIVE, scratch, '--baselines', BASELINES, '--keep', file]).done;
    const lines = text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
    rows.push(...lines);
    if (code !== 0 || !lines.length) problems.push(`the replay of ${file} broke off (${code}): ${text.slice(-300)}`);
} })));

// ---------------------------------------------------------------- wasm, records that come late, rollback
const loaded = rows.filter(r => r.base).sort((a, b) => b.ticks - a.ticks);
tell(`${loaded.length} starts of ${rows.length} play to the end: wasm and rollback`);
let checked = 0;
const checks = loaded.flatMap(r => checksOf(r, NATIVE, WASM, { problems, each: () => { if (++checked % 50 === 0) tell(`${checked} checks of ${loaded.length * 5}`); } }));
await pool(JOBS, checks);

// ---------------------------------------------------------------- two peers of one room, the later ones from its baselines
// (Those that a ship was taken out of are not of one room: it was taken out where each of them began.)
const alone = { 'with one start only (the room had no baseline)': 0, 'with ships taken out that only the fuzz harness makes': 0 }, still = [];
const letPass = new LetPass();
let together = 0;
await pool(JOBS, files.flatMap(file => {
    const room = path.basename(file, '.room'), starts = rows.filter(r => r.room === path.basename(file)), whole = starts.filter(r => r.base && r.first === 'matched');
    if (whole.length < 2) { const why = Object.keys(alone)[starts.length < 2 ? 0 : 1]; alone[why]++; if (starts.length >= 2 && !starts.some(r => r.first === 'refused')) problems.push(`${room}: no two starts of it match`); return []; }
    return [{ go: async () => {
        const { code, text } = await run('node', [path.join(HARNESS, 'two_joiners.mjs'), WASM, ...whole.map(r => r.base), '--seed', String(SEED)]).done;
        letPass.add(text);
        if (code === 0) together++;
        else if (code === 3) still.push(room);
        else problems.push(`two peers of ${room}: ${text.trim().match(/^Error: .*/m)?.[0].slice(0, 600) ?? text.trim().slice(-600)}`);
    } }];
}));

const result = path.join(DIR, 'result.jsonl');
fs.writeFileSync(result, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const { report } = await import('./report_rooms.mjs');
problems.push(...report([result], !MEASURE));
console.log(`\n## Two peers of one room, the later from a baseline\n\nAlike in ${together} rooms, with a record late, a rollback and a join within one in each; and in ${still.length} more that have no record to come late then${still.length ? `: ${still.join(', ')}` : ''}.\n${letPass}`);
for (const [why, n] of Object.entries(alone)) console.log(`Not compared: ${n} ${why}.`);
if (!together && !ONLY) problems.push('no two peers of a room were compared');
if (problems.length) console.log(`\n## Not passed\n\n${problems.map(p => `- ${p}`).join('\n')}`);
else console.log('\nPassed.');
tell(`done; ${result}`);
process.exit(problems.length ? 1 : 0);
