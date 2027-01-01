/**
 * What the checks of the switch between the engines share
 * (scripts/rust_switch_browser.mjs, scripts/rust_copies_other_build_browser.mjs):
 * a server with the made-up data, a headless Chrome, and a simulation worker
 * whose "Rust" core is TypeScript's on a world of its own, which refuses after
 * as many ticks as it is told.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';
import { readResourceFork } from 'resource_fork';
import { buildResourceFork } from 'resource_fork/write';

export const NOVA = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** A folder that is gone at the exit, and what is told of to be stopped then. */
export function workFolder(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
    const servers = [];
    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => process.exit(1));
    }
    process.on('exit', () => {
        for (const server of servers) {
            server.kill();
        }
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    return { dir, servers };
}

export function checks() {
    const failures = [];
    return {
        failures,
        check(ok, what) {
            console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
            if (!ok) {
                failures.push(what);
            }
        },
    };
}

const SYNTHETIC = path.join(NOVA, 'test_fixtures/synthetic/Nova Files/Synthetic Data.ndat');

/** The made-up data, with what the title screen cannot be without: its
 * background, for which one of that data's own pictures does. */
export async function makeDataFolder(dir) {
    const { data } = (await readResourceFork(SYNTHETIC, false)).PICT[700];
    fs.mkdirSync(path.join(dir, 'Nova Files'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Plug-ins'));
    fs.copyFileSync(SYNTHETIC, path.join(dir, 'Nova Files/Synthetic Data.ndat'));
    fs.writeFileSync(path.join(dir, 'Nova Files/Title.ndat'), new Uint8Array(buildResourceFork([{
        type: 'PICT', id: 8000, name: 'Title',
        data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice(),
    }])));
    return dir;
}
/** (One for all the servers of a check.) */
const dataFolder = work => work.data ??= makeDataFolder(path.join(work.dir, 'data'));

/** The server of the build in `nova`, on the made-up data. */
export async function serve(work, port, { nova = NOVA, env, data = env === undefined } = {}) {
    env = { ...env, ...(data ? { NOVA_DATA_PATH: await dataFolder(work) } : {}) };
    const cwd = fs.mkdtempSync(path.join(work.dir, 'cwd'));
    const { NOVA_BYO_ONLY, NOVA_DATA_PATH, NODE_ENV, ...rest } = process.env;
    const server = spawn(process.execPath, [path.join(nova, 'dist/server.js')],
        { cwd, env: { ...rest, PORT: String(port), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    work.servers.push(server);
    let log = '';
    for (const stream of [server.stdout, server.stderr]) {
        stream.on('data', data => { log += data; });
    }
    for (let i = 0; !log.includes(`listening at port ${port}`); i++) {
        if (server.exitCode !== null || i > 600) {
            throw new Error(`No server at port ${port}: ${log.slice(-1000)}`);
        }
        await wait(100);
    }
    return {
        url: `http://127.0.0.1:${port}`, log: () => log, cwd, pid: server.pid,
        stop: () => new Promise(resolve => { server.on('exit', resolve); server.kill(); }),
    };
}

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

export const launch = work => puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? newestChrome(), headless: 'shell', protocolTimeout: 120000,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--no-sandbox', '--mute-audio', '--window-size=1024,700'],
    defaultViewport: { width: 1024, height: 700 },
    userDataDir: path.join(work.dir, 'profile'),
});

export const REASON = 'A ship here carries "Made-up Gun", which the Rust engine does not know';

/** The simulation worker with a test core that refuses once it has played
 * `ticks` (0: before the room; Infinity: never). `told`: counted from when the
 * page says so (`refuseSoon`), however long it was in getting there. */
export async function testWorker(ticks, { told = false } = {}) {
    const cores = `
        import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
        import { SimulationGameDataResource } from '../nova_plugin/core/index.js';
        import { TypeScriptCore } from './typescript_core.js';
        const TICKS = ${ticks}, REASON = ${JSON.stringify(REASON)};
        let counts = ${!told};
        new BroadcastChannel('test core').onmessage = () => { counts = true; };
        export const ENGINE_START_LIMIT_MS = 20000;
        export class WorkerEngine { }
        export async function engineCore(request, world, makeWorld, onDifference) {
            if (!(request.module instanceof WebAssembly.Module) || !(request.tables.byteLength > 1000)) {
                throw new Error('no engine was handed over');
            }
            if (TICKS === 0) { return { refusal: REASON }; }
            const other = await makeWorld();
            other.resources.set(CommunicatorResource, world.resources.get(CommunicatorResource));
            return { makeCore: options => {
                const core = new TypeScriptCore(other, other.resources.get(SimulationGameDataResource), options);
                let refused = false, played = 0;
                return new Proxy(core, { get(target, name) {
                    if (name === 'refusal') { return refused ? REASON : undefined; }
                    const member = Reflect.get(target, name, target);
                    if (typeof member !== 'function') { return member; }
                    if (name === 'step') {
                        return (...args) => {
                            if (counts && !refused && ++played > TICKS) {
                                refused = true;
                                if (request.kind === 'both') {
                                    onDifference({ tick: core.tick, fileName: 'engines-' + core.tick + '.json',
                                        report: JSON.stringify({ madeUp: true, tick: core.tick }) });
                                }
                            }
                            return refused ? undefined : member.apply(target, args);
                        };
                    }
                    if (['fastForward', 'restoreGenesis', 'restoreBaseline', 'rollbackTo', 'rewindTo'].includes(name)) {
                        return (...args) => refused ? false : member.apply(target, args);
                    }
                    return member.bind(target);
                } });
            } };
        }`;
    const built = await esbuild.build({
        entryPoints: [path.join(NOVA, 'dist/src/communication/simulation_bridge_browser_worker_entry.js')],
        bundle: true, minify: true, write: false, logLevel: 'error', format: 'esm', platform: 'browser',
        define: { 'process.env.NODE_ENV': '"development"' },
        plugins: [{ name: 'test cores', setup(build) {
            build.onLoad({ filter: /[\\/]engine_cores\.js$/ }, args =>
                ({ contents: cores, resolveDir: path.dirname(args.path), loader: 'js' }));
        } }],
    });
    return built.outputFiles[0].text;
}

export const refuseSoon = page => page.evaluate(() => {
    const channel = new BroadcastChannel('test core');
    channel.postMessage('now');
    channel.close();
});

/**
 * A page that notes what it asks for. `answers`: path -> what it gets in the
 * place of the server's answer. Without the service worker, whose answers are
 * not seen here and cannot be replaced, unless the page is to have it.
 */
export async function openPage(context, answers = {}, { serviceWorker = false } = {}) {
    const page = await context.newPage();
    const asked = [], errors = [], said = [];
    page.on('console', message => {
        said.push(message.text().slice(0, 200));
        // (Or what was written there is held as long as the page is.)
        for (const arg of message.args()) { arg.dispose().catch(() => { }); }
    });
    if (!serviceWorker) {
        await page.setBypassServiceWorker(true);
        // (Or the page waits for one that it has just registered.)
        await page.evaluateOnNewDocument(() => { delete Navigator.prototype.serviceWorker; });
    }
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('request', request => {
        const { pathname } = new URL(request.url());
        asked.push(pathname);
        if (Object.keys(answers).length > 0) {
            const answer = answers[pathname];
            void (answer ? request.respond(answer) : request.continue()).catch(() => { });
        }
    });
    await page.setRequestInterception(Object.keys(answers).length > 0);
    return Object.assign(page, { asked, errors, said });
}

/** What a page gets for the build's engine to have that of `file` instead
 * (scripts/rust_faulty_engine.mjs). */
export function engineAnswers(file) {
    const wasm = fs.readFileSync(file);
    const manifest = JSON.parse(fs.readFileSync(path.join(NOVA, 'dist/rust/engine.json'), 'utf8'));
    return {
        '/rust/engine.json': { status: 200, contentType: 'application/json', body: JSON.stringify({ engine: {
            ...manifest, bytes: wasm.length, sha256: createHash('sha256').update(wasm).digest('hex') } }) },
        [`/rust/${manifest.file}`]: { status: 200, contentType: 'application/wasm', body: wasm },
    };
}

export const WORKER = '/simulation_bridge_browser_worker_bundle.js';
export const inSpace = page => page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
    { timeout: 60000, polling: 50 });
export async function openTitle(page, url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window.novaTitle && window.novaPilotStore), { timeout: 25000, polling: 50 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await wait(300);
}
/** A new pilot, by the title's own dialog, and into its ship. */
export async function newPilot(page) {
    await page.keyboard.press('n');
    await page.waitForSelector('[data-testid=new-pilot-name]', { visible: true, timeout: 20000 });
    await page.keyboard.press('Enter');
    await inSpace(page);
}
export async function enterShip(page) {
    await page.evaluate(() => window.novaTitle.action.next('enterShip'));
    await inSpace(page);
}
/** The title's Open Pilot, and what its last message says. */
async function openPilots(page) {
    await page.evaluate(() => window.novaTitle.action.next('openPilot'));
    await page.waitForSelector('[data-testid=open-pilot-open]', { visible: true, timeout: 10000 });
}
/** The pilot `id` is the title's from here on. */
export async function openPilot(page, id) {
    await openPilots(page);
    await page.click(`[data-testid=open-pilot-entry-${id}]`);
    await page.click('[data-testid=open-pilot-open]');
    await page.waitForSelector('[data-testid=open-pilot-open]', { hidden: true, timeout: 10000 });
}
/** The first pilot of the list as a file at `file`, by that dialog's Export. */
export async function exportPilot(page, file) {
    const dir = `${file}.download`;
    fs.rmSync(dir, { recursive: true, force: true });
    await (await page.createCDPSession()).send('Browser.setDownloadBehavior',
        { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
    await openPilots(page);
    await page.click('[data-testid=open-pilot-export]');
    for (let i = 0; i < 100; i++) {
        const name = fs.existsSync(dir) && fs.readdirSync(dir).find(name => name.endsWith('.plt'));
        if (name) {
            fs.renameSync(path.join(dir, name), file);
            fs.rmdirSync(dir);
            return;
        }
        await wait(100);
    }
    throw new Error('no file came of Export');
}
/** The pilot of `file`, by that dialog's Import and Open. */
export async function importPilot(page, file) {
    await openPilots(page);
    await (await page.$('[data-testid=open-pilot-file]')).uploadFile(file);
    const status = '[data-testid=open-pilot-status]';
    await page.waitForFunction(status => /^(?!Importing).+/.test(document.querySelector(status).textContent), { timeout: 20000 }, status);
    const said = await page.$eval(status, e => e.textContent);
    if (!/^Imported/.test(said)) { throw new Error(said); }
    await page.click('[data-testid=open-pilot-open]');
    await wait(500);
    return said;
}
export async function leaveToTitle(page) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.novaClientState().kind === 'title', { timeout: 30000, polling: 50 });
    await wait(500);
}
export const words = page => page.evaluate(() => {
    const text = id => document.getElementById(id)?.textContent;
    let line;
    const find = node => {
        if (node?.name === 'StatusLine') { line = node.children[0]?.text; }
        node?.children?.forEach(find);
    };
    find(window.app?.stage);
    return { label: text('nova-engine-label'),
        notice: document.querySelector('#nova-engine-notice > div')?.textContent, line };
});

/** Notes every label, notice and message line from here on, as they are drawn
 * (`window.seenWords`), so that a page that was busy for a second misses none. */
export const noteWords = page => page.evaluateOnNewDocument(() => {
    window.seenWords = { label: [], notice: [], line: [] };
    const note = (what, text) => {
        if (text !== undefined && text !== null && window.seenWords[what].at(-1) !== text) { window.seenWords[what].push(text); }
    };
    const find = node => {
        if (node?.name === 'StatusLine') { note('line', node.children[0]?.text); }
        node?.children?.forEach(find);
    };
    (function look() {
        note('label', document.getElementById('nova-engine-label')?.textContent);
        note('notice', document.querySelector('#nova-engine-notice > div')?.textContent);
        find(window.app?.stage);
        requestAnimationFrame(look);
    })();
});
/** Until the page has shown `text` as its `what`; whether it did. */
export const hasSaid = (page, what, text, timeout = 30000) => page.waitForFunction(
    (what, text) => window.seenWords[what].includes(text), { timeout, polling: 50 }, what, text)
    .then(() => true, () => false);

/** Until the game has played on by `ticks`: from which tick to which. */
export async function playsOn(page, ticks = 20) {
    const tick = () => page.evaluate(() => [...window.displayWorld?.resources ?? []]
        .find(([r]) => /^SimulationTime/.test(r.name))?.[1]?.frame ?? 0);
    const from = await tick();
    for (let i = 0; i < 300; i++) {
        const to = await tick();
        if (to >= from + ticks) { return [from, to]; }
        await wait(100);
    }
    return undefined;
}

/** Every live record of the pilot store, decoded, with its number. */
export const records = page => page.evaluate(async () => {
    await window.novaPilotStore?.flush();
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('novajs');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const rows = await new Promise((resolve, reject) => {
        const request = db.transaction('pilotData').objectStore('pilotData').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    db.close();
    const values = {};
    for (const row of rows) {
        if (row.enc !== 'deleted') {
            values[row.key] = row.enc === 'plain' ? row.data
                : await new Response(new Blob([row.data]).stream()
                    .pipeThrough(new DecompressionStream('gzip'))).text();
        }
    }
    return values;
});
export const pilots = page => page.evaluate(() =>
    JSON.parse(localStorage.getItem('novajs:pilots') ?? '{"pilots":[]}').pilots);
