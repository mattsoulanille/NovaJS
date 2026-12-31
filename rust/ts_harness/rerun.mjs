// What survey.mjs and scene_baselines.mjs share: processes side by side, and the checks of a start that the engine can play.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** Every process of ours that still runs: they end with us. */
const running = new Set();
process.on('exit', () => { for (const c of running) c.kill(); });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1));
/** `f` of each whole line of a file, which may be longer than the longest string there is (a digest a tick, over an hour of play). */
export function linesOf(file, f) {
    const out = [], fd = fs.openSync(file, 'r'), chunk = Buffer.alloc(1 << 24);
    let rest = Buffer.alloc(0);
    try {
        for (let n; (n = fs.readSync(fd, chunk)) > 0;) {
            const all = Buffer.concat([rest, chunk.subarray(0, n)]), end = all.lastIndexOf(10);
            if (end >= 0) for (const l of all.toString('utf8', 0, end).split('\n')) out.push(f(l));
            rest = Buffer.from(all.subarray(end + 1));
        }
        // (A last line without its end was cut off, or is the engine's way to end.)
        if (rest.length) out.push(f(rest.toString('utf8')));
    } finally { fs.closeSync(fd); }
    return out;
}
/** Its exit code and what it said; `log`: into that file too. */
export function run(cmd, a, { cwd, env = {}, log } = {}) {
    const child = spawn(cmd, a, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    const out = [];
    if (log) fs.writeFileSync(log, '');
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { out.push(d); if (log) fs.appendFileSync(log, d); });
    const done = new Promise(resolve => {
        const end = code => { running.delete(child); resolve({ code, text: Buffer.concat(out).toString() }); };
        child.on('error', e => { out.push(Buffer.from(String(e))); end('not started'); });
        child.on('close', (code, signal) => end(code ?? signal));
    });
    return { child, done };
}
/** Runs [{weight, go}] side by side, never above `jobs` together; the first that fits goes next. */
export async function pool(jobs, tasks) {
    const left = [...tasks];
    let used = 0;
    await new Promise((resolve, reject) => {
        const next = () => {
            if (!left.length && !used) return resolve();
            for (let i = 0; i < left.length;) {
                const w = Math.min(jobs, left[i].weight ?? 1);
                if (used + w > jobs) { i++; continue; }
                const [task] = left.splice(i, 1);
                used += w;
                task.go().then(() => { used -= w; next(); }, reject);
            }
        };
        next();
    });
}

/** The checks of the row `r` of replay_rooms.mjs, whose bundle and inputs are at `r.base`: wasm, late records, rollback. What they say goes into `r.reruns`. */
export function checksOf(r, NATIVE, WASM, { problems, each = () => { }, late, share, maxdelay, display, start }) {
    const data = [`${r.base}.bundle.json`, `${r.base}.inputs.json`], tool = path.join(import.meta.dirname, 'run_wasm.mjs');
    r.reruns = {};
    const check = (name, cmd, a, after = () => ({})) => ({ go: async () => {
        const { code, text } = await run(cmd, a).done, n = re => Number(text.match(re)?.[1] ?? 0);
        const said = { ok: code === 0, back: n(/: (\d+) rollbacks/), late: n(/came late: (\d+)/) || n(/: (\d+) of \d+ records late/), ...(code === 0 ? after() : { said: `${code}: ${text.trim().slice(-600)}` }) };
        r.reruns[name] = said;
        if (!said.ok) problems.push(`${name} of ${path.basename(r.base)}: ${said.said}`);
        each();
    } });
    const digests = `${r.base}.digests`, dir = `${r.base}.late`;
    if (late !== undefined) {
        fs.mkdirSync(dir, { recursive: true });
        for (const [k, to] of ['bundle.json', 'inputs.json'].entries()) { fs.rmSync(path.join(dir, to), { force: true }); fs.symlinkSync(path.resolve(data[k]), path.join(dir, to)); }
    }
    return [
        ...['rollback-ring', 'rollback-many', 'rollback'].map(m => check(m, 'node', [tool, WASM, ...data, '-', `--${m}`])),
        check('rollback, native', NATIVE, ['rollback', ...data]),
        // (`start`: back to the room as it was loaded, too.)
        ...(start ? [check('rollback to the start, native', NATIVE, ['rollback', ...data, '0'])] : []),
        // (`late`: a seed; `share`: of how many records; `maxdelay`: by how many ticks at most.)
        ...(late === undefined ? [] : [check('late log', 'node', [path.join(import.meta.dirname, 'late_log.mjs'), WASM, dir, '--seed', String(late), ...(share === undefined ? [] : ['--late', String(share)]), ...(maxdelay === undefined ? [] : ['--maxdelay', String(maxdelay)])])]),
        // (`display`: the recording that the row is of. What the display is told, each frame, against TS's encoder.)
        ...(display === undefined ? [] : [check('display', 'node', [path.join(import.meta.dirname, '../bench/bridge/check.mjs'), WASM, r.base, '--room', display, '--rollback'])]),
        check('wasm', 'sh', ['-c', `"$0" run "$2" "$3" /dev/null --digest "$4.n" --digest-every 1 && node "$5" "$1" "$2" "$3" /dev/null --digest "$4.w" --digest-every 1`, NATIVE, WASM, ...data, digests, tool], () => {
            // (The two write their lines differently: the hashes.)
            const [a, b] = ['n', 'w'].map(x => linesOf(`${digests}.${x}`, l => JSON.parse(l).hash));
            for (const x of ['n', 'w']) fs.rmSync(`${digests}.${x}`);
            const d = a.findIndex((h, i) => h !== b[i]);
            return a.length && a.length === b.length && d < 0 ? {} : { ok: false, said: `its digest is not the native one at tick ${d} (${a.length} and ${b.length} ticks)` };
        })];
}
