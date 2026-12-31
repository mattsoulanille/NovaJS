/**
 * The Rust engine's texts and wasm in a real browser (docs/rust_engine.md):
 * headless Chrome, made-up data (test_fixtures/synthetic, and a plug-in made
 * here), servers of its own.
 *
 *   [PORT=8470] [OUT=<dir>] node scripts/rust_tables_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`;
 *   takes PORT and the two after it; CHROME_PATH optional)
 *
 *  1. SERVER'S DATA. A worker of a page fetches the wasm (fetch_engine.ts)
 *     and the tables, loads them, and asks what can't be played.
 *  2. OWN FILES. A page of a server without any game data mounts a folder
 *     with the same files (the folder prompt is answered as in
 *     byo_data_browser.mjs): the tables made in the browser are, byte for
 *     byte, those of the server that reads these files.
 *  3. THE FOLDER CHANGED. Its plug-in is another one of the same name and
 *     size at the next load. The tables are the new ones, though the
 *     service worker still has the old ones in its cache; and the old ones
 *     again when the old plug-in is back.
 *
 * Exits 0 when every check passed. Times print as lines starting `MEASURE`.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';
import { readResourceFork } from 'resource_fork';
import { buildResourceFork } from 'resource_fork/write';

const NOVA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 8470);
const CHROME = process.env.CHROME_PATH ?? newestChrome();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-rust-tables-'));
const servers = [];
// (At the exit, so that a run that fails while it prepares leaves nothing either.)
process.on('exit', () => {
    for (const server of servers) {
        server.kill();
    }
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
});

function newestChrome() {
    const dir = path.join(os.homedir(), '.t3/tools/chrome-headless-shell');
    const found = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name === 'chrome-headless-shell')
        .map(entry => path.join(entry.parentPath, entry.name)).sort() : [];
    if (found.length === 0) {
        throw new Error('Set CHROME_PATH (a chrome-headless-shell)');
    }
    return found.at(-1);
}

const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// ── The data: two folders that differ in some bytes of one file ────────
const SYNTHETIC = path.join(NOVA, 'test_fixtures/synthetic/Nova Files/Synthetic Data.ndat');
const PLUGIN = 'Plug-ins/Faster Blaster.ndat';
const original = (await readResourceFork(SYNTHETIC, false)).wëap[128];

/** The synthetic game with a plug-in that sets its first gun's reload time. */
function folder(name, reload) {
    const dir = path.join(work, name);
    fs.mkdirSync(path.join(dir, 'Nova Files'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Plug-ins'));
    fs.copyFileSync(SYNTHETIC, path.join(dir, 'Nova Files/Synthetic Data.ndat'));
    const data = new Uint8Array(original.data.buffer, original.data.byteOffset, original.data.byteLength).slice();
    // (wëap Reload is its first field.)
    new DataView(data.buffer).setInt16(0, reload);
    fs.writeFileSync(path.join(dir, PLUGIN), new Uint8Array(
        buildResourceFork([{ type: 'wëap', id: 128, name: original.name, data }])));
    return dir;
}
const folders = { old: folder('old', 17), new: folder('new', 23) };
const sizes = Object.values(folders).map(dir => fs.statSync(path.join(dir, PLUGIN)).size);
check(sizes[0] === sizes[1], `the plug-ins are of one size (${sizes[0]} bytes)`);

const files = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    fs.createReadStream(path.join(work, decodeURIComponent(req.url))).on('error', () => res.destroy()).pipe(res);
});

// ── The servers ────────────────────────────────────────────────────────
async function serve(port, env) {
    const cwd = path.join(work, `cwd${port}`);
    fs.mkdirSync(cwd);
    const { NOVA_BYO_ONLY, NOVA_DATA_PATH, NODE_ENV, ...rest } = process.env;
    const server = spawn(process.execPath, [path.join(NOVA, 'dist/server.js')],
        { cwd, env: { ...rest, PORT: String(port), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    servers.push(server);
    let log = '';
    for (const stream of [server.stdout, server.stderr]) {
        stream.on('data', data => { log += data; });
    }
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; !log.includes(`listening at port ${port}`); i++) {
        if (server.exitCode !== null || i > 600) {
            throw new Error(`No server at port ${port}: ${log.slice(-1000)}`);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return url;
}
const tablesOf = async url => Buffer.from(
    await (await fetch(url + '/gameData/engineTables.json')).arrayBuffer());

// ── The worker: the client's own modules, bundled as the client's are ──
const worker = (await esbuild.build({
    stdin: {
        resolveDir: path.join(NOVA, 'dist/src/rust_engine'), contents: `
        import { fetchEngine } from './fetch_engine.js';
        import { engineLoader } from './engine_loader.js';
        import { whatRustCannotPlay } from './unplayable.js';
        onmessage = async ({ data: base }) => {
            const ms = {};
            const timed = async (name, work) => {
                const start = performance.now();
                try { return await work(); } finally { ms[name] = +(performance.now() - start).toFixed(1); }
            };
            const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
                .map(b => b.toString(16).padStart(2, '0')).join('');
            try {
                const { module, manifest, reason } = await timed('fetchEngine', () => fetchEngine(base));
                if (!module) { throw new Error(reason); }
                const wasm = await (await fetch(base + '/rust/' + manifest.file)).arrayBuffer();
                await timed('of that the hash', () => hex(wasm));
                const answer = await timed('tables', async () => {
                    const response = await fetch(base + '/gameData/engineTables.json');
                    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
                });
                if (answer.status !== 200) { throw new Error(new TextDecoder().decode(answer.bytes)); }
                const engine = engineLoader(await WebAssembly.instantiate(module, {}));
                await timed('load_tables', () => engine.loadTables(answer.bytes));
                const cannot = await timed('whatRustCannotPlay', () => whatRustCannotPlay(engine, answer.bytes)?.message);
                const { dataId, gameData } = JSON.parse(new TextDecoder().decode(answer.bytes));
                postMessage({ ms, sha: await hex(answer.bytes), dataId, cannot, reload: gameData.Weapon['nova:128'].reload });
            } catch (e) {
                postMessage({ ms, error: String(e.stack ?? e) });
            }
        };` },
    bundle: true, minify: true, write: false, logLevel: 'error', format: 'iife', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
})).outputFiles[0].text;

/** What a worker of `page` gets and loads. */
async function inWorker(page, what) {
    const got = await page.evaluate(code => new Promise(resolve => {
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        const worker = new Worker(url);
        const done = answer => { worker.terminate(); URL.revokeObjectURL(url); resolve(answer); };
        worker.onmessage = event => done(event.data);
        worker.onerror = event => done({ error: event.message });
        worker.postMessage(location.origin);
    }), worker);
    console.log('MEASURE ' + JSON.stringify({ what, ms: got.ms }));
    check(!got.error, `${what}: wasm and tables are fetched and loaded in a worker${got.error ? `: ${got.error}` : ''}`);
    check(got.cannot === undefined, `${what}: all of it can be played`);
    return got;
}

let browser;
try {
    await new Promise(resolve => files.listen(0, '127.0.0.1', resolve));
    const [old, changed, none] = await Promise.all([
        serve(PORT, { NOVA_DATA_PATH: folders.old }),
        serve(PORT + 1, { NOVA_DATA_PATH: folders.new }),
        serve(PORT + 2, { NOVA_BYO_ONLY: '1' }),
    ]);
    const want = { old: sha(await tablesOf(old)), new: sha(await tablesOf(changed)) };
    check(want.old !== want.new, 'the two servers have other tables');

    browser = await puppeteer.launch({
        executablePath: CHROME, headless: 'shell', protocolTimeout: 120000,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
            '--no-sandbox', '--mute-audio'],
        userDataDir: path.join(work, 'profile'),
    });

    // 1. (Any page of the server will do: /version is the quickest.)
    const plain = await browser.newPage();
    await plain.goto(old + '/version');
    for (const what of ["server's data", "server's data, again"]) {
        check((await inWorker(plain, what)).sha === want.old, `${what}: the tables are the server's`);
    }
    await plain.close();

    // 2 and 3.
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    const { port } = files.address();
    const urlOf = (name, file) => `http://127.0.0.1:${port}/${encodeURIComponent(`${name}/${file}`)}`;
    const mounted = () => page.waitForFunction(() => window.novaBoot?.local, { timeout: 60000, polling: 50 });
    async function mount(name) {
        await page.goto(`${none}/?mute=1&nointro&byoTestHook`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 50 });
        await page.evaluate(list => window.novaByoTest.provideFolder('My Nova', list),
            ['Nova Files/Synthetic Data.ndat', PLUGIN].map(file => ({ path: file, url: urlOf(name, file) })));
        await mounted();
    }
    /** Another plug-in in the folder that the page remembers, which it reads at its next load. */
    async function change(name) {
        await page.evaluate(async (file, url) => {
            let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('My Nova');
            const [plugins, plugin] = file.split('/');
            dir = await dir.getDirectoryHandle(plugins);
            const to = await (await dir.getFileHandle(plugin)).createWritable();
            await (await fetch(url)).body.pipeTo(to);
        }, PLUGIN, urlOf(name, PLUGIN));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await mounted();
    }
    const keptTables = () => page.evaluate(async () => {
        const kept = [];
        for (const name of await caches.keys()) {
            if (await (await caches.open(name)).match('/gameData/engineTables.json')) {
                kept.push(name);
            }
        }
        return kept.length;
    });
    const seen = {};
    for (const [what, name, load, kept] of [
        ['own files', 'old', mount, 1], ['own files, changed', 'new', change, 2],
        ['own files, changed back', 'old', change, 2],
    ]) {
        await load(name);
        for (const again of ['', ', asked again']) {
            const got = await inWorker(page, what + again);
            check(got.sha === want[name], `${what}${again}: byte for byte those of the server with these files`);
            seen[name] = got.reload;
        }
        check(await keptTables() === kept, `${what}: the service worker keeps the tables of ${kept} folder(s)`);
    }
    check(seen.old !== seen.new, `the gun's reload time is the folder's (${seen.old} and ${seen.new} ms)`);
    check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
    await browser?.close();
    files.close();
}
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
