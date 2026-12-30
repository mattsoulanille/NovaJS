// Runs bench jobs in headless Chrome's dedicated worker:
//   node bench_chrome.mjs <jobs.json> <outDir>
// jobs.json: [{ id, engine: 'ts'|'wasm', label, scene, inputs, seed?, mode?,
//   tsBundle?, wasm?, bundle?, trace?, params, worker? }] with paths relative to rust/.
// worker: another worker module than chrome/worker.mjs, with a result of its
// own shape (bench/bridge).
// Serves rust/ on a free port (never 8000) with COOP/COEP headers (so the
// worker is cross-origin isolated and its clock fine-grained), launches
// chrome-headless-shell (CHROME_PATH: the binary, or a directory to search
// for the newest one) through puppeteer-core with --mute-audio, runs each job
// in a fresh worker, and closes the browser.
//
// GC: each job runs under a CDP trace (categories devtools.timeline +
// blink.user_timing); the worker brackets every timed region with
// performance.mark, and the MinorGC/MajorGC events on the worker's thread
// inside a bracket are counted.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const [jobsPath, outDir] = process.argv.slice(2);
const jobs = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

export function findChrome() {
    let p = process.env.CHROME_PATH || path.join(process.env.HOME, '.t3/tools/chrome-headless-shell');
    if (fs.statSync(p).isFile()) return p;
    const found = [];
    const walk = d => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const f = path.join(d, e.name);
            if (e.isDirectory()) walk(f);
            else if (e.name === 'chrome-headless-shell') found.push(f);
        }
    };
    walk(p);
    const ver = f => (/(\d+)\.(\d+)\.(\d+)\.(\d+)/.exec(f) || []).slice(1).map(Number);
    found.sort((a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0); return 0; });
    if (!found.length) throw new Error(`no chrome-headless-shell under ${p}`);
    return found[found.length - 1];
}

const MIME = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.jsonl': 'text/plain' };
const server = http.createServer((req, res) => {
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (req.method === 'POST' && url.startsWith('/upload/')) {
        // ?part=N: part 0 creates the file, later parts append (the worker
        // sends them in order, one at a time).
        const name = url.slice('/upload/'.length);
        const part = Number(new URLSearchParams(req.url.split('?')[1] ?? '').get('part') ?? 0);
        const dest = path.resolve(root, name);
        if (!dest.startsWith(path.join(root, 'out') + path.sep)) { res.writeHead(403, headers).end(); return; }
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            (part === 0 ? fs.writeFileSync : fs.appendFileSync)(dest, Buffer.concat(chunks));
            res.writeHead(200, headers).end('ok');
        });
        return;
    }
    // Files under rust/ only; absolute paths (wasm builds outside the tree)
    // are mapped through /abs/ for the files the jobs name.
    let file;
    if (url.startsWith('/abs/')) {
        file = url.slice(4);
        if (!allowedAbs.has(file)) { res.writeHead(403, headers).end(); return; }
    } else {
        file = path.resolve(root, '.' + url);
        if (!file.startsWith(root + path.sep)) { res.writeHead(403, headers).end(); return; }
    }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404, headers).end(); return; }
        res.writeHead(200, { ...headers, 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(data);
    });
});
const allowedAbs = new Set();
const toUrl = p => {
    if (!p) return p;
    if (path.isAbsolute(p) && !p.startsWith(root + path.sep)) { allowedAbs.add(p); return '/abs' + p; }
    return '/' + path.relative(root, path.resolve(root, p));
};
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const chrome = findChrome();
// One evaluate runs a whole job (~1-3 min for bench200 TS); puppeteer's
// default 180 s protocolTimeout is too close. A crashed page is caught below
// and fails the job at once, so the timeout only bounds a real hang.
const jobTimeoutMs = 1000 * Number(process.env.BENCH_CHROME_JOB_TIMEOUT_S ?? 1800);
const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    protocolTimeout: jobTimeoutMs,
    args: ['--mute-audio', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const version = await browser.version();
const cdp = await browser.target().createCDPSession();
const jsVersion = (await cdp.send('Browser.getVersion')).jsVersion;
// BENCH_CHROME_TRACE=0 runs without the CDP trace (no GC figures) to check
// that tracing does not perturb the timings.
const tracing = process.env.BENCH_CHROME_TRACE !== '0';
try {
    for (const job of jobs) {
        const page = await browser.newPage();
        // A renderer crash rejects the job at once (page.evaluate would
        // otherwise wait for protocolTimeout).
        let crashed;
        const crash = new Promise((_, reject) => page.once('error', e => { crashed = e; reject(new Error(`job ${job.id}: renderer crashed (${e.message})`)); }));
        crash.catch(() => {});
        const t0 = Date.now();
        await page.goto(`http://127.0.0.1:${port}/bench/chrome/index.html`);
        await page.waitForFunction('window.ready === true');
        const urlJob = { ...job, scene: toUrl(job.scene), inputs: toUrl(job.inputs), seed: toUrl(job.seed),
            tsBundle: toUrl(job.tsBundle), worker: toUrl(job.worker), wasm: toUrl(job.wasm), bundle: toUrl(job.bundle),
            trace: job.trace ? path.relative(root, path.resolve(root, job.trace)) : undefined };
        if (tracing) await page.tracing.start({ categories: ['devtools.timeline', 'blink.user_timing'] });
        let res, err;
        try { res = await Promise.race([page.evaluate(j => window.runJob(j), urlJob), crash]); } catch (e) { err = e; }
        if (crashed) throw err;
        const traceBuf = tracing ? Buffer.from(await page.tracing.stop()) : null;
        const trace = tracing ? JSON.parse(traceBuf.toString('utf8')) : { traceEvents: [] };
        await page.close();
        if (err) throw err;
        res.gc = tracing ? gcByRegion(trace.traceEvents) : null;
        res.harness = { jobWallMs: Date.now() - t0, cdpTraceBytes: traceBuf?.length ?? 0, cdpTraceEvents: trace.traceEvents.length };
        const out = { engine: job.engine === 'ts' ? `ts-${job.mode}` : 'wasm', label: job.label, host: 'chrome-worker',
            chrome: version, v8: jsVersion, chromePath: chrome, repeat: job.repeat ?? 1, scene: job.sceneName, ships: job.ships, slice: job.slice, ...res };
        fs.writeFileSync(path.join(outDir, `${job.id}.json`), JSON.stringify(out, null, 1));
        if (job.worker) { console.log(`chrome ${job.id}: done in ${((Date.now() - t0) / 1000).toFixed(0)} s`); continue; }
        const m = res.measurements;
        const checks = Object.values(m).filter(x => x.check).every(x => x.check === 'ok');
        console.log(`chrome ${job.label} ${job.sceneName}: step ${m.step.median.toFixed(2)}us resim_k8 ${m.resim_k8.median.toFixed(1)}us `
            + `rollback_k8 ${m.rollback_k8.median.toFixed(1)}us isolated=${res.crossOriginIsolated} res=${(res.timerResolutionMs * 1000).toFixed(1)}us checks ${checks ? 'ok' : 'FAILED'}`);
    }
} finally {
    // browser.close() hangs after a renderer crash: give it 15 s, then kill
    // the browser process.
    const proc = browser.process();
    let timer;
    const closed = await Promise.race([browser.close().then(() => true, () => false),
        new Promise(r => { timer = setTimeout(() => r(false), 15000); })]);
    clearTimeout(timer);
    if (!closed && proc && proc.exitCode === null) { console.error('browser.close() timed out: killing chrome'); proc.kill('SIGKILL'); }
    server.close();
}

function gcByRegion(events) {
    const marks = events.filter(e => e.cat?.includes('blink.user_timing') && e.name?.startsWith('bench:'));
    const out = {};
    if (!marks.length) return out;
    const tid = marks[0].tid, pid = marks[0].pid;
    const gcs = events.filter(e => e.pid === pid && e.tid === tid && (e.name === 'MinorGC' || e.name === 'MajorGC') && e.ph === 'X');
    const open = {};
    for (const m of marks) {
        const [, phase, name] = m.name.split(':');
        if (phase === 'start') open[name] = m.ts;
        else if (open[name] !== undefined) {
            const inside = gcs.filter(g => g.ts >= open[name] && g.ts < m.ts);
            out[name] = { count: inside.length, totalMs: inside.reduce((a, g) => a + g.dur / 1000, 0), maxMs: Math.max(0, ...inside.map(g => g.dur / 1000)) };
        }
    }
    return out;
}
