// Runs parts of bench/last.sh in headless Chrome: node bench/last_run.mjs <dir of last.sh> [--rounds N] [--quick] <part>...     (parts: fights rooms load join ways display memory)
// Rounds within a part: each room with each engine, whose order turns by one from round to round. Every sample has a browser context, a page and a worker of its own, and nothing else runs.
// Adds to <dir>/rows.tsv, a line a figure: part, room, engine, round, figure, value, unit, same (1: the room was TS's to the last bit), from, to (seconds since 1970, of that figure's own clock).
// Prints how long each part took. Exit 1: a room was not TS's.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { caughtUp } from '../ts_harness/catch_up.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const ROUNDS = Number(option('--rounds') ?? 0), QUICK = args.includes('--quick') && args.splice(args.indexOf('--quick'), 1).length > 0, DIR = path.resolve(args.shift()), PARTS = args;
const inRoom = (room, f) => path.join(DIR, 'rooms', room, f), WASM = path.join(DIR, 'wasm.wasm'), BRIDGE = path.join(DIR, 'bridge.wasm'), TS = path.join(DIR, 'ts_bundle.mjs');
const ALL = fs.readdirSync(path.join(DIR, 'rooms')), have = l => l.filter(r => ALL.includes(r)), REAL = have(['rdense50', 'rwings50', 'rdense110', 'rwings110']), MADE = have(['missiles110', 'wings110']), ROOMS = have(['stock', 'installed', 'battle']);
const quick = QUICK ? { budgetMs: 100, warmupMs: 50, globalWarmupMs: 200, minSamples: 4 } : { budgetMs: 1000, warmupMs: 200, globalWarmupMs: 1000, minSamples: 16 };

const protocol = (room, engine, ks) => ({ room, engine, kind: 'protocol', params: { ks, ...quick, only: ['step', 'snapshot', ...ks.map(k => `rollback_k${k}`)] },
    at: { scene: inRoom(room, 'scene.json'), inputs: inRoom(room, 'inputs.json'), digests: inRoom(room, 'digests.json'), ts: TS, ...engine === 'ts' ? { seed: inRoom(room, 'seed.json') } : { wasm: WASM, bundle: engine === 'rust-own' ? path.join(DIR, 'fights', room, 'bundle.json') : inRoom(room, 'bundle.json') } } });
const joiner = (room, tick, engine, kind, more = {}) => ({ room: `${room}`, engine, kind, ...more, at: { ts: TS, wasm: WASM, scene: inRoom(room, 'scene.json'), tables: inRoom(room, 'tables.json'), ...engine === 'ts' ? { seed: inRoom(room, 'seed.json') } : {},
    ...Object.fromEntries(['digests', 'inputs', 'room', 'rest', 'snapshot'].map(f => [f, inRoom(room, `at${tick}.${f}.json`)])), bytes: inRoom(room, `at${tick}.bytes`), ...more.at } });
const WARM = { warm: inRoom('warm', 'bundle.json'), warmInputs: inRoom('warm', 'inputs.json') };
/** part -> [rounds, jobs of a round: those of one room stand together, an array of its engines] */
const PLAN = {
    // The rollbacks, the step and the snapshot of the fights.
    fights: [7, () => [...REAL, ...MADE].map(r => { const ks = r === 'rdense110' ? [6, 8, 15, 30, 60] : [8, 60]; return [protocol(r, 'ts', ks), protocol(r, 'rust', ks), ...REAL.includes(r) ? [protocol(r, 'rust-own', ks)] : []]; })],
    rooms: [7, () => ROOMS.map(r => ['ts', 'rust'].map(e => protocol(r, e, [6, 15, 30, 60])))],
    // A system is entered in the page's first worker.
    load: [7, () => [...REAL.filter(r => /110/.test(r)), ...ROOMS].map(r => ['ts', 'rust'].map(e => joiner(r, 3, e, 'enter', { rolls: 1 })))],
    join: [7, () => have(['rdense110', 'rwings110', 'wings110']).map(r => ['ts', 'rust'].map(e => joiner(r, 300, e, 'join')))],
    ways: [7, () => have(['rdense110', 'installed']).map(r => [['afresh', { before: 1 }], ['posted', { before: 1, post: true }], ['kept', { at: { other: inRoom(r === 'installed' ? 'installed2' : 'rwings110', 'at3.room.json') } }], ['warm-up', { at: WARM }]]
        .map(([way, more]) => ({ ...joiner(r, 3, 'rust', 'enter', { rolls: 36, ...more }), engine: `rust, ${way}` })))],
    display: [3, () => [...REAL, ...ROOMS].map(r => ['ts', 'rust'].map(engine => ({ room: r, engine, kind: 'display', worker: '/bench/bridge/worker.mjs', params: QUICK ? { from: 60, to: 120, warmup: 1, passes: 1 } : { from: 60, to: 360, warmup: 1, passes: 3 },
        at: { scene: inRoom(r, 'scene.json'), inputs: inRoom(r, 'inputs.json'), seed: inRoom(r, 'seed.json'), tsBundle: TS, ...engine === 'ts' ? {} : { wasm: BRIDGE, bundle: inRoom(r, 'bundle.json') } } })))],
    memory: [3, () => [...REAL.filter(r => /110/.test(r)), ...ROOMS].map(r => ['ts', 'rust'].map(e => joiner(r, 3, e, 'memory')))],
};
for (const p of PARTS) if (!PLAN[p]) throw new Error(`no part ${p}: ${Object.keys(PLAN).join(' ')}`);

const MIME = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
    const file = path.resolve(ROOT, `.${decodeURIComponent(req.url.split('?')[0])}`), headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
    if (!file.startsWith(ROOT + path.sep)) return res.writeHead(403, headers).end();
    fs.readFile(file, (err, data) => err ? res.writeHead(404, headers).end() : res.writeHead(200, { ...headers, 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(data));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = f => f.startsWith('/bench/') ? f : `/${path.relative(ROOT, f)}`;
const chromeIn = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? chromeIn(path.join(d, e.name)) : e.name === 'chrome-headless-shell' ? [path.join(d, e.name)] : []);
const chrome = process.env.CHROME_PATH ?? chromeIn(path.join(process.env.HOME, '.t3/tools/chrome-headless-shell')).toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, args: ['--mute-audio', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
fs.writeFileSync(path.join(DIR, 'chrome.txt'), `${await browser.version()}\n`);

/** One sample. */
async function sample(job) {
    const context = await browser.createBrowserContext(), page = await context.newPage();
    try {
        const crash = new Promise((_, no) => page.once('error', e => no(new Error(`the page crashed: ${e.message}`))));
        crash.catch(() => { });
        await page.goto(`http://127.0.0.1:${server.address().port}/bench/last_page.html`);
        await page.waitForFunction('window.ready === true');
        const at = Object.fromEntries(Object.entries(job.at).map(([k, f]) => [k, url(f)])), { room, engine, ...rest } = job;
        const said = await Promise.race([page.evaluate(j => window.runJob(j), { worker: '/bench/last_worker.mjs', ...rest, engine: engine === 'ts' ? 'ts' : 'wasm', at, ...job.kind === 'display' ? at : {} }), crash]);
        if (said.waits) {
            const { client } = page.workers()[0];
            await client.send('HeapProfiler.collectGarbage');
            said.heap = await client.send('Runtime.getHeapUsage');
        }
        return said;
    } finally { await context.close(); }
}
/** Its figures: [name, value, unit, from, to]. */
function figures(job, said) {
    const s = ms => ms / 1000, acts = (said.acts ?? []).map(a => [a.name, a.ms, 'ms', s(a.from), s(a.from + a.ms)]);
    if (job.kind === 'protocol') return Object.entries(said.measurements).flatMap(([name, m]) => [[name, m.median, 'us', s(m.from), s(m.to)], [`${name}, p95`, m.p95, 'us', s(m.from), s(m.to)], [`${name}, mean`, m.mean, 'us', s(m.from), s(m.to)]]);
    const [from, to] = [s(said.began), s(said.ended)];
    if (job.kind === 'enter') {
        const rolls = acts.filter(a => a[0].startsWith('rollback')), sum = l => l.reduce((n, a) => n + a[1], 0), rest = acts.filter(a => !rolls.includes(a)), out = [...rest];
        // (Loading: all up to the first step but the module's compiling, a kept engine's room before, and a warm-up.)
        out.push(['loaded', sum(rest.filter(a => /^the (data|system|room|tables)$/.test(a[0]))), 'ms', from, to]);
        if (said.compiledOnPage !== undefined) out.push(['compile, on the page', said.compiledOnPage, 'ms', from, to]);
        if (rolls.length) out.push(['the first rollback', rolls[0][1], 'ms', rolls[0][3], rolls[0][4]]);
        if (rolls.length >= 36) for (const [name, a, b] of [['rollbacks 1 to 6', 0, 6], ['rollbacks 7 to 24', 6, 24], ['a warm rollback', 24, 36]]) {
            const l = rolls.slice(a, b), one = l.map(r => r[1]).toSorted((x, y) => x - y);
            out.push([name, name === 'a warm rollback' ? one[one.length >> 1] : sum(l), 'ms', l[0][3], l.at(-1)[4]]);
        }
        return out;
    }
    if (job.kind === 'join') return [...acts, ['loaded', said.load, 'ms', from, to], ...[1, 2].flatMap(speed => {
        const c = caughtUp(said.load, said.step, speed, 1000);
        return [[`caught up at ${speed}x`, c.there, 'ms', from, to], [`ticks played at ${speed}x`, c.at, 'ticks', from, to]];
    })];
    if (job.kind === 'memory') {
        const mib = b => b / 2 ** 20, h = said.heap;
        return [...job.engine === 'ts' ? [] : [['wasm, loaded', mib(said.loaded), 'MiB', from, to], ['wasm, ring full', mib(said.full), 'MiB', from, to]], ['script heap, ring full', mib(h.usedSize), 'MiB', from, to], ['buffers, ring full', mib(h.backingStorageSize ?? 0), 'MiB', from, to]];
    }
    // (The size of TS's message: counted by last_prep.mjs.)
    const sum = (...l) => l.reduce((n, k) => n + said.us[k], 0), size = job.engine === 'ts' ? JSON.parse(fs.readFileSync(inRoom(job.room, 'messages.json'), 'utf8')).ts : said.bytesPerFrame;
    return [...Object.entries(said.us).map(([k, v]) => [k, v, 'us', from, to]), ["the engine's side", sum('encode', 'pack', 'send'), 'us', from, to], ["the screen's side", sum('receive', 'decode', 'apply'), 'us', from, to], ['bytes', size, 'B', from, to], ['step, encode, pack without inner clocks', said.checkUs, 'us', from, to], ['first frame, encode', said.firstFrameUs.encode, 'us', from, to], ['first frame, decode', said.firstFrameUs.decode, 'us', from, to]];
}
const rowsFile = path.join(DIR, 'rows.tsv');
if (!fs.existsSync(rowsFile)) fs.writeFileSync(rowsFile, 'part\troom\tengine\tround\tfigure\tvalue\tunit\tsame\tfrom\tto\n');
let wrong = 0;
try {
    for (const part of PARTS) {
        const [rounds, jobs] = PLAN[part], began = Date.now(), n = ROUNDS || rounds, took = new Map();
        for (let round = 0; round < n; round++) for (const engines of jobs()) for (const i of engines.keys()) {
            const job = engines[(i + round) % engines.length], t = Date.now(), start = t / 1000;
            let said;
            try { said = await sample(job); } catch (e) { wrong++; console.error(`${part} ${job.room} ${job.engine}: ${String(e.message ?? e).slice(0, 700)}`); continue; }
            // (The display's worker tells TS's own digest of its last tick, or Rust's.)
            const same = job.kind === 'display' ? said.hash >>> 0 === JSON.parse(fs.readFileSync(inRoom(job.room, 'digests.json'), 'utf8'))[job.params.to] : said.same;
            if (!same) { wrong++; console.error(`${part} ${job.room} ${job.engine}: NOT AS TS`); }
            if (said.isolated === false || said.crossOriginIsolated === false) throw new Error('the page is not isolated: its clock is coarse');
            if (job.kind === 'display') Object.assign(said, { began: t, ended: Date.now() });
            fs.appendFileSync(rowsFile, figures(job, said).map(([f, v, unit, from, to]) => `${[part, job.room, job.engine, round, f, v, unit, +same, (from || start).toFixed(3), (to || Date.now() / 1000).toFixed(3)].join('\t')}\n`).join(''));
            took.set(`${job.room} ${job.engine}`, (took.get(`${job.room} ${job.engine}`) ?? 0) + Date.now() - t);
        }
        const all = Object.keys(PLAN).includes(part) ? (Date.now() - began) / 1000 : 0;
        console.log(`PART ${part}: ${all.toFixed(0)} s for ${n} rounds (${(all / n).toFixed(1)} s a round; planned ${rounds} rounds, ${(all / n * rounds / 60).toFixed(1)} min). Seconds a sample: ${[...took].map(([k, v]) => `${k} ${(v / n / 1000).toFixed(1)}`).join(', ')}`);
    }
} finally {
    const proc = browser.process(), closed = await Promise.race([browser.close().then(() => true, () => false), new Promise(r => setTimeout(() => r(false), 15_000).unref())]);
    if (!closed) proc?.kill('SIGKILL');
    server.close();
}
process.exit(wrong ? 1 : 0);
