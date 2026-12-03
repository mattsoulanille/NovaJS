/**
 * Bring-your-own data, end to end in headless Chrome (docs/byo_data.md).
 *
 *   PORT=<a server WITH data> [BYO_PORT=<a NOVA_BYO_ONLY=1 server>] \
 *     node scripts/byo_data_browser.mjs [OUT=<screenshot dir>] [PHASES=a,b,...]
 *   (from packages/nova; Nova_Data linked; CHROME_PATH optional)
 *
 * A headless browser cannot drive the native folder picker, so the page is
 * opened with `?byoTestHook` (client/byo/boot.ts): the harness serves the
 * files from Nova_Data over a local file server and the page copies them
 * into its origin-private file system and mounts that directory — a real
 * FileSystemDirectoryHandle, remembered in IndexedDB exactly like a picked
 * folder. Nothing is copied on disk outside the browser's temp profile.
 *
 * Phases:
 *   stock     cold mount + parse of the stock Nova Files, title, game entry;
 *             warm reload (remembered folder, cached hashes and responses);
 *             then OFFLINE (devtools offline): reload, title, play.
 *   plugins   cold + warm with Matthew's plug-in set, the Mac resource-fork
 *             plug-ins presented as their resource forks flattened into
 *             .ndat files (what a .rez/.ndat copy of them would hold).
 *   macraw    the plug-ins as a browser really sees them (Mac files have an
 *             empty data fork): the "can't read these" panel.
 *   multi     two browsers on BYO_PORT with the SAME files meet in one
 *             room; a third with a DIFFERENT set is told which files differ
 *             and flies in its own data's room.
 * Measurements (times, peak RSS of the browser's process tree) print as
 * JSON lines starting `MEASURE`.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOVA_DATA = path.join(__dirname, '..', 'Nova_Data');
const PORT = process.env.PORT;
const BYO_PORT = process.env.BYO_PORT;
if (!PORT) {
    throw new Error('Set PORT (your own server, with data)');
}
const OUT = process.argv[2] ?? process.env.OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'byo-'));
fs.mkdirSync(OUT, { recursive: true });
const PHASES = (process.env.PHASES ?? 'stock,plugins,macraw,multi').split(',');
// chrome-headless-shell: full Chrome's new headless mode hung on
// page.screenshot with the game's WebGL page up (2026-12-01).
const CHROME = process.env.CHROME_PATH ?? path.join(os.homedir(),
    '.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.24',
    'chrome-headless-shell-mac-arm64/chrome-headless-shell');
const wait = ms => new Promise(r => setTimeout(r, ms));

const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
function measure(what, data) {
    console.log('MEASURE ' + JSON.stringify({ what, ...data }));
}

// ── The file server: Nova_Data, read in place ──────────────────────────
const served = new Map(); // id -> { file, fork }
let nextId = 0;
function serve(file, fork = 'data') {
    const id = String(nextId++);
    served.set(id, { file, fork });
    return id;
}
let fileRequests = 0;
const fileServer = http.createServer((req, res) => {
    fileRequests++;
    if (process.env.BYO_DEBUG) {
        console.log(`  file server: ${req.method} ${req.url}`);
    }
    const id = decodeURIComponent((req.url ?? '').replace(/^\/f\//, ''));
    const entry = served.get(id);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!entry) {
        res.statusCode = 404;
        res.end();
        return;
    }
    const file = entry.fork === 'resource'
        ? path.join(entry.file, '..namedfork', 'rsrc') : entry.file;
    res.setHeader('Content-Type', 'application/octet-stream');
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
});
await new Promise(r => fileServer.listen(0, '127.0.0.1', r));
const FILES = `http://127.0.0.1:${fileServer.address().port}/f/`;

function resourceForkSize(file) {
    try {
        return fs.statSync(path.join(file, '..namedfork', 'rsrc')).size;
    } catch {
        return 0;
    }
}

/**
 * The folder a browser would get. `macPlugins`: 'flatten' presents each
 * Mac resource-fork plug-in as "<name>.ndat" holding its resource fork;
 * 'raw' as the empty data fork a browser really sees; 'skip' leaves the
 * Plug-ins folder out. `only` limits the plug-ins to those names.
 */
function folderFiles({ macPlugins = 'skip', only } = {}) {
    const list = [];
    const novaFiles = path.join(NOVA_DATA, 'Nova Files');
    for (const name of fs.readdirSync(novaFiles)) {
        if (!name.startsWith('.')) {
            list.push({ path: `Nova Files/${name}`, url: FILES + serve(path.join(novaFiles, name)) });
        }
    }
    if (macPlugins === 'skip' && !only) {
        return list;
    }
    const plugins = path.join(NOVA_DATA, 'Plug-ins');
    const add = (file, rel) => {
        const isDataFork = /\.(ndat|npif|rez)$/i.test(file);
        if (isDataFork) {
            list.push({ path: `Plug-ins/${rel}`, url: FILES + serve(file) });
        } else if (macPlugins === 'flatten' && resourceForkSize(file) > 0) {
            list.push({ path: `Plug-ins/${rel}.ndat`, url: FILES + serve(file, 'resource') });
        } else if (macPlugins === 'raw') {
            list.push({ path: `Plug-ins/${rel}`, url: FILES + serve(file) });
        }
    };
    for (const name of fs.readdirSync(plugins)) {
        if (name.startsWith('.') || (only && !only.includes(name))) {
            continue;
        }
        const full = path.join(plugins, name);
        if (fs.statSync(full).isDirectory()) {
            for (const inner of fs.readdirSync(full)) {
                if (!inner.startsWith('.')) {
                    add(path.join(full, inner), `${name}/${inner}`);
                }
            }
        } else {
            add(full, name);
        }
    }
    return list;
}

function folderBytes(list) {
    let bytes = 0;
    for (const { url } of list) {
        const { file, fork } = served.get(url.slice(FILES.length));
        bytes += fork === 'resource' ? resourceForkSize(file) : fs.statSync(file).size;
    }
    return bytes;
}

// ── The browser ────────────────────────────────────────────────────────
const browsers = [];
async function launch(tag) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), `nova-byo-${tag}-`));
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: 'shell', protocolTimeout: 600000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
            '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: profile,
    });
    browsers.push({ browser, profile });
    return browser;
}

/** Game-data responses a mounted page got from the NETWORK (a leak of the
 * server's data into a bring-your-own session), by tag. */
const networkGameData = {};
function watch(page, tag) {
    if (process.env.BYO_DEBUG) {
        // Requests that took over 2 s, page and workers alike.
        const started = new Map();
        page.on('request', request => started.set(request, Date.now()));
        page.on('requestfinished', request => {
            const ms = Date.now() - (started.get(request) ?? Date.now());
            if (ms > 2000) {
                console.log(`  [${tag} slow] ${ms} ms ${request.method()} ${request.url().replace(/^https?:\/\/[^/]+/, '')}`);
            }
        });
    }
    page.on('response', response => {
        const url = response.url();
        if (response.status() >= 400) {
            errors.push(`${tag}: HTTP ${response.status()} ${url.replace(/^https?:\/\/[^/]+/, '')}`
                + (response.fromServiceWorker() ? ' (service worker)' : ''));
        }
        if (/\/gameData\/|\/preloadData\.json/.test(url) && !response.fromServiceWorker()
            && url.includes('byoTestHook') === false) {
            (networkGameData[tag] ??= []).push(url.replace(/^https?:\/\/[^/]+/, ''));
        }
    });
    page.on('pageerror', e => errors.push(`${tag}: ${String(e).slice(0, 300)}`));
    page.on('console', m => {
        if (process.env.BYO_DEBUG && ['error', 'warn', 'log'].includes(m.type())) {
            console.log(`  [${tag} ${m.type()}] ${m.text().slice(0, 300)}`);
        }
        if (m.type() === 'error') {
            errors.push(`${tag}: ${m.text().slice(0, 300)}`);
        }
    });
}

/**
 * Peak summed RSS (MB) of `browser`'s process tree while `body` runs (the
 * whole browser: renderers, GPU, the service worker), and the peak heap of
 * the parse worker alone (JS heap + ArrayBuffer backing stores, from the
 * devtools protocol) when `page` is given.
 */
async function peakRss(browser, body, page) {
    const root = browser.process()?.pid;
    let peak = 0;
    let workerPeak = 0;
    const sampleWorker = async () => {
        for (const worker of page?.workers() ?? []) {
            if (!worker.url().includes('byo_data_worker')) {
                continue;
            }
            try {
                const usage = await worker.client.send('Runtime.getHeapUsage');
                workerPeak = Math.max(workerPeak,
                    usage.usedSize + (usage.backingStorageSize ?? 0));
            } catch {
                // The worker went away mid-sample.
            }
        }
    };
    const sample = () => {
        try {
            const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
                .trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
            const tree = new Set([root]);
            let grew = true;
            while (grew) {
                grew = false;
                for (const [pid, ppid] of rows) {
                    if (tree.has(ppid) && !tree.has(pid)) {
                        tree.add(pid);
                        grew = true;
                    }
                }
            }
            const total = rows.filter(([pid]) => tree.has(pid))
                .reduce((sum, [, , rss]) => sum + rss, 0) / 1024;
            peak = Math.max(peak, total);
        } catch {
            // ps raced a process exit; next sample.
        }
    };
    const timer = setInterval(() => {
        sample();
        void sampleWorker();
    }, 150);
    try {
        const result = await body();
        sample();
        await sampleWorker();
        return {
            result, peakMB: Math.round(peak),
            ...(page ? { parseWorkerPeakMB: Math.round(workerPeak / 1e6) } : {}),
        };
    } finally {
        clearInterval(timer);
    }
}

const kind = page => page.evaluate(() => window.novaClientState?.().kind);
async function waitKind(page, kinds, timeout = 240000) {
    await page.waitForFunction(k => k.includes(window.novaClientState?.().kind),
        { timeout, polling: 100 }, kinds);
}
const bootTimings = page => page.evaluate(() => {
    const boot = window.novaBoot;
    return boot && {
        timings: boot.timings, offline: boot.offline,
        local: boot.local && {
            name: boot.local.name, fingerprint: boot.local.fingerprint,
            mount: boot.local.mount.timings, parse: boot.local.host.loadResult ?? null,
            unsupported: boot.local.mount.unsupported.length,
        },
    };
});

/** Opens `url`, answers the folder prompt with `files` (copied into OPFS
 * folder `name`), and waits for the title (or `until`). */
async function mountAndWait(page, url, name, files, until = ['title']) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 100 });
    const copyStart = Date.now();
    await page.evaluate((n, f) => window.novaByoTest.provideFolder(n, f), name, files);
    const copyMs = Date.now() - copyStart;
    console.log(`  copied ${files.length} files into the page's folder "${name}" in ${copyMs} ms`);
    const handedAt = await page.evaluate(() => performance.now());
    await clickPlayIfAsked(page, until);
    await waitKind(page, until);
    const readyAt = await page.evaluate(() => performance.now());
    return { copyMs, mountToReadyMs: Math.round(readyAt - handedAt) };
}

/** The folder notes panel ("Play") shows for skipped Mac plug-ins. */
async function clickPlayIfAsked(page, until, shotName) {
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
        const state = await page.evaluate(() => ({
            kind: window.novaClientState?.().kind,
            play: [...document.querySelectorAll('#nova-byo-overlay button')]
                .some(b => b.textContent === 'Play'),
        }));
        if (until.includes(state.kind)) {
            return;
        }
        if (Date.now() % 5000 < 120) {
            console.log('  waiting: ' + JSON.stringify(await page.evaluate(() => ({
                kind: window.novaClientState?.().kind,
                overlay: document.getElementById('nova-byo-overlay')?.innerText?.slice(0, 100),
            }))));
        }
        if (state.play) {
            if (shotName) {
                await page.screenshot({ path: path.join(OUT, `${shotName}.png`) });
            }
            await page.evaluate(() => [...document.querySelectorAll('#nova-byo-overlay button')]
                .find(b => b.textContent === 'Play').click());
            return;
        }
        await wait(100);
    }
}

/** Waits until the title screen is built and drawn. */
async function titleBuilt(page) {
    await waitKind(page, ['title']);
    await page.evaluate(() => window.novaTitle?.buildPromise);
    await wait(1500);
}

async function newPilotIntoSpace(page) {
    // A fresh profile has no pilot: n + Enter on the title (memory: deploy
    // notes), then wait for space.
    await titleBuilt(page);
    await page.keyboard.press('n');
    await wait(800);
    await page.keyboard.press('Enter');
    // A new pilot's first entry plays its chär's intro (title/
    // intro_screen.ts, a total conversion's runs for minutes): skip it.
    // skip() ends the pictures; a text page already up waits for its Okay
    // (Return), which White Dwarf's shows at once.
    // The new-pilot dialog can also still be up when the first Enter
    // came before it took the keyboard (seen once in the plugins phase):
    // Enter again.
    const skipIntro = setInterval(() => {
        page.evaluate(() => {
            window.novaIntro?.skip();
            return window.novaIntro !== undefined
                || document.body.innerText.includes('Create a new pilot');
        }).then(waiting => waiting && page.keyboard.press('Enter'))
            .catch(() => undefined);
    }, 500);
    try {
        await waitKind(page, ['inSpace']);
    } catch (e) {
        await page.screenshot({ path: path.join(OUT, 'new_pilot_stuck.png') });
        throw e;
    } finally {
        clearInterval(skipIntro);
    }
    await wait(3000);
}

const BASE = `http://localhost:${PORT}`;

// ── stock: cold, warm, offline ─────────────────────────────────────────
if (PHASES.includes('stock')) {
    const browser = await launch('stock');
    const page = await browser.newPage();
    watch(page, 'stock');
    const files = folderFiles();
    console.log(`stock folder: ${files.length} files, ${(folderBytes(files) / 1e6).toFixed(1)} MB`);

    // Baseline: the server's data, same browser profile (SW installs here).
    const serverStart = Date.now();
    const { peakMB: serverPeak } = await peakRss(browser, async () => {
        await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded' });
        await waitKind(page, ['title']);
    });
    measure('server data: navigation to title', { ms: await page.evaluate(() => Math.round(performance.now())), wallMs: Date.now() - serverStart, peakMB: serverPeak });
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'server_title.png') });
    // Installable: Chrome's own verdict on the manifest + service worker.
    const installCdp = await page.target().createCDPSession();
    const { installabilityErrors } = await installCdp.send('Page.getInstallabilityErrors');
    const { url: manifestUrl } = await installCdp.send('Page.getAppManifest');
    console.log(`  manifest ${manifestUrl}; installability errors: ${JSON.stringify(installabilityErrors)}`);
    check(installabilityErrors.length === 0, 'PWA: Chrome reports the app installable');

    const { result: cold, peakMB, parseWorkerPeakMB } = await peakRss(browser, () =>
        mountAndWait(page, `${BASE}/?mute=1&byoTestHook&choose`, 'stock', files), page);
    measure('stock cold: folder handed over to title', { ...cold, peakMB, parseWorkerPeakMB, boot: await bootTimings(page) });
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'stock_cold_title.png') });
    check((await bootTimings(page))?.local?.fingerprint?.length === 32, 'stock: mounted the folder');

    await newPilotIntoSpace(page);
    await page.screenshot({ path: path.join(OUT, 'stock_in_space.png') });
    check(await kind(page) === 'inSpace', 'stock: in space on the player\'s own files');

    const { result: warmMs, peakMB: warmPeak } = await peakRss(browser, async () => {
        await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
        await waitKind(page, ['title']);
        return page.evaluate(() => Math.round(performance.now()));
    });
    measure('stock warm: navigation to title', { ms: warmMs, peakMB: warmPeak, boot: await bootTimings(page) });
    check((await bootTimings(page))?.local?.mount?.hashedFiles === 0, 'stock warm: no file re-hashed');

    // Offline: devtools offline, reload, play.
    const cdp = await page.target().createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions',
        { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' })
        .catch(e => errors.push('offline goto: ' + e.message));
    await waitKind(page, ['title']);
    const offlineBoot = await bootTimings(page);
    measure('stock offline: navigation to title', { ms: await page.evaluate(() => Math.round(performance.now())), boot: offlineBoot });
    check(offlineBoot?.offline === true, 'offline: the page knows it has no server');
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'offline_title.png') });
    // The pilot made online is still the active one: Enter Ship.
    await page.keyboard.press('Enter');
    await waitKind(page, ['inSpace'], 30000).catch(async () => {
        await newPilotIntoSpace(page);
    });
    await wait(5000);
    await page.screenshot({ path: path.join(OUT, 'offline_in_space.png') });
    const offlineTick = await page.evaluate(() => window.novaSim?.status?.()?.tick ?? null);
    check(await kind(page) === 'inSpace', 'offline: in space with no network (in-page relay)');
    console.log(`  offline sim status: ${JSON.stringify(offlineTick)}`);
    await cdp.send('Network.emulateNetworkConditions',
        { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    // Back online: the title's "Use the server's data" forgets the folder.
    await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'local_title_buttons.png') });
    await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.evaluate(() => [...document.querySelectorAll('#nova-byo-title-links button')]
            .find(b => b.textContent === 'Use the server\'s data').click()),
    ]);
    await titleBuilt(page);
    check(await page.evaluate(() => window.novaBoot?.local === undefined),
        'the title\'s "Use the server\'s data" goes back to the server\'s data');
    await browser.close();
}

// ── plugins: Matthew's set, flattened to data-fork files ───────────────
if (PHASES.includes('plugins')) {
    const browser = await launch('plugins');
    const page = await browser.newPage();
    watch(page, 'plugins');
    const files = folderFiles({ macPlugins: 'flatten' });
    console.log(`plug-in folder: ${files.length} files, ${(folderBytes(files) / 1e6).toFixed(1)} MB`);
    const { result: cold, peakMB, parseWorkerPeakMB } = await peakRss(browser, () =>
        mountAndWait(page, `${BASE}/?mute=1&byoTestHook&choose`, 'plugins', files), page);
    measure('plugins cold: folder handed over to title', { ...cold, peakMB, parseWorkerPeakMB, boot: await bootTimings(page) });
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'plugins_cold_title.png') });
    const { result: warmMs, peakMB: warmPeak } = await peakRss(browser, async () => {
        await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
        await waitKind(page, ['title']);
        return page.evaluate(() => Math.round(performance.now()));
    });
    measure('plugins warm: navigation to title', { ms: warmMs, peakMB: warmPeak, boot: await bootTimings(page) });
    await newPilotIntoSpace(page);
    await page.screenshot({ path: path.join(OUT, 'plugins_in_space.png') });
    check(await kind(page) === 'inSpace', 'plugins: in space with the plug-in set');
    await browser.close();
}

// ── macraw: what a browser really sees of Mac plug-ins ─────────────────
if (PHASES.includes('macraw')) {
    const browser = await launch('macraw');
    const page = await browser.newPage();
    watch(page, 'macraw');
    const files = folderFiles({ macPlugins: 'raw' });
    await page.goto(`${BASE}/?mute=1&byoTestHook&choose`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000 });
    await page.screenshot({ path: path.join(OUT, 'choose_folder_panel.png') });
    await page.evaluate((f) => window.novaByoTest.provideFolder('macraw', f), files);
    await clickPlayIfAsked(page, ['title'], 'mac_plugins_panel');
    await waitKind(page, ['title']);
    const boot = await bootTimings(page);
    check(boot?.local?.unsupported > 0, `macraw: ${boot?.local?.unsupported} Mac plug-in files named as unreadable`);
    await browser.close();
}

// ── multi: equal and different data on a relay-only server ─────────────
if (PHASES.includes('multi')) {
    if (!BYO_PORT) {
        throw new Error('Set BYO_PORT (a NOVA_BYO_ONLY=1 server) for the multi phase');
    }
    const RELAY = `http://localhost:${BYO_PORT}`;
    const system = 'nova:130';
    const stock = folderFiles();
    const different = folderFiles({ only: ['Starbridge Bay.rez'] });

    const pageFor = async (tag, files) => {
        const browser = await launch(tag);
        const page = await browser.newPage();
        watch(page, tag);
        await mountAndWait(page, `${RELAY}/?mute=1&byoTestHook&system=${encodeURIComponent(system)}`,
            tag, files, ['inSpace']);
        await wait(4000);
        return page;
    };
    const localUuid = page => page.evaluate(() => {
        for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
            for (const [component] of entity.components) {
                if (component.name === 'ShipControl') {
                    return uuid;
                }
            }
        }
        return null;
    });
    const roomOf = page => page.evaluate(s => window.novaRoomKeys?.keyFor(s), system);

    const a = await pageFor('peerA', stock);
    const b = await pageFor('peerB', stock);
    const aUuid = await localUuid(a);
    const bUuid = await localUuid(b);
    await wait(3000);
    const bSeesA = await b.evaluate(u => window.displayWorld?.entities.has(u), aUuid);
    const aSeesB = await a.evaluate(u => window.displayWorld?.entities.has(u), bUuid);
    console.log(`  rooms: A ${await roomOf(a)}, B ${await roomOf(b)}`);
    check(bSeesA && aSeesB, 'multi: two players with the same files see each other');
    await a.screenshot({ path: path.join(OUT, 'multi_same_files_A.png') });

    const c = await pageFor('peerC', different);
    const cRoom = await roomOf(c);
    const notice = await c.evaluate(() => document.getElementById('nova-data-notice')?.innerText ?? null);
    console.log(`  C's room: ${cRoom}; notice: ${JSON.stringify(notice)}`);
    await c.screenshot({ path: path.join(OUT, 'multi_different_files_C.png') });
    check(cRoom !== system && cRoom?.startsWith(system + '#'), 'multi: different files fly in their own data\'s room');
    check(Boolean(notice?.includes('Only you have: Starbridge Bay')),
        'multi: the player is told which files differ');
    const cSeesA = await c.evaluate(u => window.displayWorld?.entities.has(u), aUuid);
    check(!cSeesA, 'multi: different files do not share a simulation');
}

// ── converted: a Mac-fork server and a browser on the .rez copy ───────
if (PHASES.includes('converted')) {
    // MAC_PORT: a server whose Nova_Data holds Mac resource-fork plug-ins;
    // CONVERTED_DIR: the same data with every Mac plug-in converted to .rez
    // (plugconvert -rez; top-level X -> X/X.rez). The two must fingerprint
    // alike, so the browser lands in the server's own (archived) rooms.
    const MAC_PORT = process.env.MAC_PORT;
    const CONVERTED_DIR = process.env.CONVERTED_DIR;
    if (!MAC_PORT || !CONVERTED_DIR) {
        throw new Error('Set MAC_PORT and CONVERTED_DIR for the converted phase');
    }
    const SERVER = `http://localhost:${MAC_PORT}`;
    const system = 'nova:130';
    const files = [];
    const walk = (abs, rel) => {
        for (const name of fs.readdirSync(abs)) {
            if (name.startsWith('.')) {
                continue;
            }
            const full = path.join(abs, name);
            const r = rel ? `${rel}/${name}` : name;
            if (fs.statSync(full).isDirectory()) {
                walk(full, r);
            } else {
                files.push({ path: r, url: FILES + serve(full) });
            }
        }
    };
    walk(CONVERTED_DIR, '');
    console.log(`converted folder: ${files.length} files, ${(folderBytes(files) / 1e6).toFixed(1)} MB`);
    const serverData = await (await fetch(`${SERVER}/gameData/dataFingerprint.json`)).json();

    const macBrowser = await launch('macpeer');
    const macPage = await macBrowser.newPage();
    watch(macPage, 'server-data peer');
    await macPage.goto(`${SERVER}/?mute=1&system=${encodeURIComponent(system)}`,
        { waitUntil: 'domcontentloaded' });
    await waitKind(macPage, ['inSpace']);

    const rezBrowser = await launch('rezpeer');
    const rezPage = await rezBrowser.newPage();
    watch(rezPage, '.rez peer');
    const cold = await mountAndWait(rezPage,
        `${SERVER}/?mute=1&byoTestHook&choose&system=${encodeURIComponent(system)}`,
        'converted', files, ['inSpace']);
    const boot = await bootTimings(rezPage);
    measure('converted cold: folder handed over to in space', { ...cold, boot });
    console.log(`  server ${serverData.fingerprint}, .rez copy ${boot?.local?.fingerprint}`);
    check(boot?.local?.fingerprint === serverData.fingerprint,
        'converted: the .rez copy fingerprints exactly as the Mac-fork server');
    const room = await rezPage.evaluate(s => window.novaRoomKeys?.keyFor(s), system);
    check(room === system, `converted: the .rez peer joins the server's own room (${room})`);
    const notice = await rezPage.evaluate(() => document.getElementById('nova-data-notice')?.innerText ?? null);
    check(notice === null, 'converted: no "different game files" notice');
    await wait(5000);
    const shipOf = page => page.evaluate(() => {
        for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
            for (const [component] of entity.components) {
                if (component.name === 'ShipControl') {
                    return uuid;
                }
            }
        }
        return null;
    });
    const macShip = await shipOf(macPage);
    const rezShip = await shipOf(rezPage);
    const rezSeesMac = await rezPage.evaluate(u => window.displayWorld?.entities.has(u), macShip);
    const macSeesRez = await macPage.evaluate(u => window.displayWorld?.entities.has(u), rezShip);
    check(rezSeesMac && macSeesRez,
        'converted: the server-data player and the .rez player see each other');
    await rezPage.screenshot({ path: path.join(OUT, 'converted_rez_peer.png') });
    await macPage.screenshot({ path: path.join(OUT, 'converted_server_peer.png') });
}

// ── library: a folder of scenarios, per-scenario pilots ───────────────
if (PHASES.includes('library')) {
    // The recommended layout (docs/byo_data.md):
    //   library/Nova Files                    the base game ("EV Nova")
    //   library/Pilots/Original Ace.plt       an original pilot of the base
    //   library/Scenarios/Advanced Launchers  plug-ins on the base (with a
    //       Mac-copy folder, a pilot log and an original pilot beside)
    //   library/Scenarios/White Dwarf - Beta 1.3
    //       a total conversion: its own Nova Files (TC_DIR, default the White
    //       Dwarf Nova Files in the main checkout's Nova_Data, read in
    //       place), a .nplay and a loose .rez at its top level
    const CONVERTED_DIR = process.env.CONVERTED_DIR;
    if (!CONVERTED_DIR) {
        throw new Error('Set CONVERTED_DIR (the .rez plug-ins) for the library phase');
    }
    const TC = 'White Dwarf - Beta 1.3';
    const AL = 'Advanced Launchers';
    const files = [...folderFiles()];
    const add = (p, file) => files.push({ path: p, url: FILES + serve(file) });
    // Original pilot files: synthetic Windows .plt saves (novaparse's
    // synthetic_pilot.ts), written to the scratch output folder.
    const { buildPltPilotFile } = await import('novaparse/pilot/synthetic_pilot');
    const pilotFile = name => {
        const file = path.join(OUT, `${name}.plt`);
        fs.writeFileSync(file, buildPltPilotFile('Shuttle'));
        return file;
    };
    add('Pilots/Original Ace.plt', pilotFile('Original Ace'));
    add(`Scenarios/${AL}/Plug-ins/${AL}.rez`,
        path.join(CONVERTED_DIR, `Plug-ins/${AL}/${AL}.rez`));
    add(`Scenarios/${AL}/Plug-ins-mac/${AL}`, path.join(NOVA_DATA, `Plug-ins/${AL}`));
    add(`Scenarios/${AL}/pilotlog.txt`, path.join(NOVA_DATA, 'README.md'));
    add(`Scenarios/${AL}/Pilots/Launcher Ace.plt`, pilotFile('Launcher Ace'));
    add(`Scenarios/${AL}/Pilots/Mac Pilot`, path.join(NOVA_DATA, `Plug-ins/${AL}`));
    const tcDir = process.env.TC_DIR
        ?? '/Users/matthew/Projects/NovaJS/packages/nova/Nova_Data/Nova Files White Dwarf';
    for (const name of fs.readdirSync(tcDir)) {
        if (!name.startsWith('.')) {
            add(`Scenarios/${TC}/Nova Files/${name}`, path.join(tcDir, name));
        }
    }
    // A plug-in pack that ships an EMPTY Nova Files (Polycon does: a
    // .DS_Store): it goes on the base Nova Files, not alone.
    const PACK = 'Nuke Pack';
    add(`Scenarios/${PACK}/Nova Files/.DS_Store`, path.join(NOVA_DATA, 'README.md'));
    add(`Scenarios/${PACK}/Nova Files/Read Me.txt`, path.join(NOVA_DATA, 'README.md'));
    add(`Scenarios/${PACK}/Plug-ins/Nuke.rez`, path.join(CONVERTED_DIR, 'Plug-ins/Nuke/Nuke.rez'));
    add(`Scenarios/${TC}/Play White Dwarf.nplay`, path.join(NOVA_DATA, 'README.md'));
    add(`Scenarios/${TC}/White Dwarf Cheats.rez`, path.join(NOVA_DATA, 'Plug-ins/Starbridge Bay.rez'));
    add(`Scenarios/${TC}/Readme.txt`, path.join(NOVA_DATA, 'README.md'));

    const browser = await launch('library');
    const page = await browser.newPage();
    watch(page, 'library');
    const registry = key => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), key);
    const names = r => (r?.pilots ?? []).map(p => p.name);
    const AL_REGISTRY = `novajs:pilots:scenario:${AL}`;
    const TC_REGISTRY = `novajs:pilots:scenario:${TC}`;

    // 1. A pilot on the server's data (as every pilot before scenarios).
    await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded' });
    await newPilotIntoSpace(page);
    const serverPilots = names(await registry('novajs:pilots'));
    check(serverPilots.length === 1, `library: a server-data pilot (${serverPilots})`);

    // 2. Mount the library; the panel shows the layout, the picker lists the
    //    scenarios.
    await page.goto(`${BASE}/?mute=1&byoTestHook&choose`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 100 });
    await page.screenshot({ path: path.join(OUT, 'library_choose_panel.png') });
    check(await page.evaluate(() => document.querySelector('#nova-byo-overlay pre')?.textContent
        ?.includes('Scenarios/')), 'library: the folder panel shows the recommended layout');
    await page.evaluate((f) => window.novaByoTest.provideFolder('library', f), files);
    await page.waitForFunction(() => window.novaByoTest.pickingScenario(), { timeout: 60000, polling: 100 });
    const listed = await page.evaluate(() => [...document.querySelectorAll('#nova-byo-scenarios button[data-scenario]')]
        .map(b => b.innerText.replace(/\n/g, ' | ')));
    console.log('  picker: ' + JSON.stringify(listed));
    await page.screenshot({ path: path.join(OUT, 'library_picker.png') });
    check(JSON.stringify(listed.map(l => l.split(' | ')[0])) === JSON.stringify(['EV Nova', AL, PACK, TC]),
        'library: the base game "EV Nova" and the two scenarios in Scenarios/');
    check(listed.some(l => l.startsWith(`${AL} | 1 plug-in · the base Nova Files`)),
        'library: a plug-in-only scenario on the base Nova Files');
    check(listed.some(l => l.startsWith(`${TC} | 0 plug-ins · its own Nova Files`)),
        'library: a total conversion with its own Nova Files');
    await page.evaluate(a => window.novaByoTest.pickScenario(a), AL);
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'library_launchers_title.png') });
    check(names(await registry(AL_REGISTRY)).length === 0,
        'library: a new scenario starts with no pilots');
    await newPilotIntoSpace(page);
    const launcherPilots = names(await registry(AL_REGISTRY));
    check(launcherPilots.length === 1, `library: a pilot of ${AL} (${launcherPilots})`);
    const launcherFp = await page.evaluate(() => window.novaBoot.local.fingerprint);
    const launcherSystems = await page.evaluate(async () =>
        (await (await fetch('/gameData/ids.json')).json()).System.length);

    // 3. Open Pilot lists the scenario's original pilots; import one.
    await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
    await titleBuilt(page);
    await page.keyboard.press('o');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="open-pilot-original"]').length > 0,
        { timeout: 30000, polling: 100 });
    const originals = await page.evaluate(() => [...document.querySelectorAll('[data-testid="open-pilot-original"]')]
        .map(r => r.innerText.replace(/\n/g, ' | ')));
    console.log('  originals: ' + JSON.stringify(originals));
    await page.screenshot({ path: path.join(OUT, 'library_open_pilot_originals.png') });
    check(originals.length === 2 && originals.some(o => o.startsWith('Mac Pilot'))
        && originals.some(o => o.startsWith('Launcher Ace.plt')),
        'library: Open Pilot lists the scenario\'s original pilots');
    const fileBefore = fs.statSync(path.join(OUT, 'Launcher Ace.plt')).mtimeMs;
    await page.evaluate(() => [...document.querySelectorAll('[data-testid="open-pilot-original"]')]
        .find(r => r.innerText.startsWith('Launcher Ace.plt'))
        .querySelector('[data-testid="open-pilot-import-original"]').click());
    await page.waitForFunction(() => /Imported|Could not/.test(
        document.querySelector('[data-testid="open-pilot-status"]')?.textContent ?? ''),
        { timeout: 30000, polling: 100 });
    const importStatus = await page.evaluate(() =>
        document.querySelector('[data-testid="open-pilot-status"]').textContent);
    console.log(`  import: ${importStatus}`);
    check(importStatus.startsWith('Imported') && names(await registry(AL_REGISTRY)).length === 2,
        'library: an original pilot imports into this scenario\'s pilots');
    check(names(await registry('novajs:pilots')).length === serverPilots.length,
        'library: ...and only into this scenario');
    await page.screenshot({ path: path.join(OUT, 'library_open_pilot_imported.png') });
    await page.keyboard.press('Escape');

    // 4. The total conversion, through the title's scenario button.
    await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
    await titleBuilt(page);
    await page.evaluate(() => [...document.querySelectorAll('#nova-byo-title-links button')]
        .find(b => b.textContent.startsWith('Scenario:')).click());
    await page.waitForFunction(() => window.novaByoTest.pickingScenario(), { timeout: 30000, polling: 100 });
    await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.evaluate(t => window.novaByoTest.pickScenario(t), TC),
    ]);
    await clickPlayIfAsked(page, ['title']);
    await titleBuilt(page);
    await page.screenshot({ path: path.join(OUT, 'library_tc_title.png') });
    const tc = await page.evaluate(async () => ({
        scenario: window.novaBoot.local.scenarioId,
        fingerprint: window.novaBoot.local.fingerprint,
        systems: (await (await fetch('/gameData/ids.json')).json()).System.length,
        files: window.novaBoot.local.mount.entries.map(e => e.path),
    }));
    console.log(`  total conversion: ${tc.scenario}, ${tc.systems} systems, ${tc.files.length} files`);
    check(tc.scenario === TC && tc.systems !== launcherSystems,
        'library: the total conversion loads its own Nova Files (its own galaxy)');
    check(tc.files.every(p => !/^Nova Files\/Nova Ships/.test(p)),
        'library: ...and only those (no stock Nova Files underneath)');
    check(tc.fingerprint !== launcherFp, 'library: scenarios fingerprint apart');
    check(names(await registry(TC_REGISTRY)).length === 0,
        'library: the total conversion shows none of the other scenario\'s pilots');
    await newPilotIntoSpace(page);
    await page.screenshot({ path: path.join(OUT, 'library_tc_in_space.png') });
    check(await kind(page) === 'inSpace', 'library: in space in White Dwarf');
    check(names(await registry(TC_REGISTRY)).length === 1, 'library: a pilot of the total conversion');

    // 5. Back to Advanced Launchers: its own pilots, untouched.
    await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.pickingScenario?.(), { timeout: 60000, polling: 100 });
    await page.evaluate(a => window.novaByoTest.pickScenario(a), AL);
    await titleBuilt(page);
    check(await page.evaluate(() => window.novaBoot.local.scenarioId) === AL
        && names(await registry(AL_REGISTRY)).length === 2,
        'library: switching back shows that scenario\'s pilots');
    check(fs.statSync(path.join(OUT, 'Launcher Ace.plt')).mtimeMs === fileBefore,
        'library: the original pilot file is untouched');

    // 6. The server's data: the pilot from before, untouched.
    await page.goto(`${BASE}/?mute=1&serverData`, { waitUntil: 'domcontentloaded' });
    await titleBuilt(page);
    check(JSON.stringify(names(await registry('novajs:pilots'))) === JSON.stringify(serverPilots),
        'library: the server-data scenario keeps its pilots');

    // 7. The pack with an empty Nova Files: on the base, into space.
    check(listed.some(l => l.startsWith(`${PACK} | 1 plug-in · the base Nova Files`)),
        'library: an empty Nova Files counts as none (the base Nova Files)');
    await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.pickingScenario?.(), { timeout: 60000, polling: 100 });
    await page.evaluate(a => window.novaByoTest.pickScenario(a), PACK);
    await newPilotIntoSpace(page);
    const packFiles = await page.evaluate(() => window.novaBoot.local.mount.entries.map(e => e.path));
    // Its loose plug-in file is a plug-in of its own, as anywhere (#389).
    check(packFiles.includes('Nova Files/Nova Data 1.ndat') && packFiles.includes('Plug-ins/Nuke.rez'),
        `library: ${PACK} loads the base Nova Files with its plug-in, and flies`);
}

// ── real: Matthew's own library, and the never-fatal scenario picker ──
if (PHASES.includes('real')) {
    // REAL_LIBRARY (default ~/Projects/NovaJS/tmp/evn_test, read in place):
    // the base Nova Files plus a selection of its Scenarios/ (all of it is
    // 4 GB), with everything that sits in them — readmes, pictures, fonts,
    // videos, archives, Mac-copy folders. Symlinks are not copied (the test
    // hook's private folder has no links). Of an .app bundle only
    // Contents/Resources/Nova Files is copied: the one data folder the page
    // looks for there (Ashen Galaxy, Acheron); never Contents/MacOS. Plus
    // one deliberately broken scenario, to show recovery; "Polycon (moved)":
    // Polycon's plug-ins (Plug-ins/Polycon/) moved into its Nova Files, as
    // Matthew tried (2026-12-02): a data set with no stars, no stock art;
    // and "Mac Conversion": a total conversion whose Nova Files in its app
    // bundle are Mac resource-fork files (empty data forks), refused at the
    // picker (Ashen Galaxy and Acheron were so until their .rez copies).
    const LIBRARY = process.env.REAL_LIBRARY
        ?? path.join(os.homedir(), 'Projects/NovaJS/tmp/evn_test');
    const picks = (process.env.REAL_SCENARIOS
        ?? 'EV Classic for Nova,EV Override for Nova,Advanced Launchers,Extra Outfits,'
        + 'Planet Rico,Acheron,Polycon,Ashen Galaxy')
        .split(',');
    const files = [];
    const walk = (abs, rel) => {
        for (const name of fs.readdirSync(abs)) {
            // .DS_Store is kept: Polycon's Nova Files holds only that.
            if (name.startsWith('.') && name !== '.DS_Store') {
                continue;
            }
            const full = path.join(abs, name);
            const stat = fs.lstatSync(full);
            if (stat.isSymbolicLink()) {
                continue;
            }
            if (stat.isDirectory() && name.endsWith('.app')) {
                const novaFiles = path.join(full, 'Contents/Resources/Nova Files');
                if (fs.existsSync(novaFiles)) {
                    walk(novaFiles, `${rel}/${name}/Contents/Resources/Nova Files`);
                }
                continue;
            }
            if (stat.isDirectory()) {
                walk(full, `${rel}/${name}`);
            } else {
                files.push({ path: `${rel}/${name}`, url: FILES + serve(full) });
            }
        }
    };
    walk(path.join(LIBRARY, 'Nova Files'), 'Nova Files');
    for (const scenario of picks) {
        walk(path.join(LIBRARY, 'Scenarios', scenario), `Scenarios/${scenario}`);
    }
    // Polycon's 12 files are one plug-in: a folder in its Plug-ins (they
    // refer to each other's new ids; Matthew's ruling on #389).
    const polyconPlugins = path.join(LIBRARY, 'Scenarios/Polycon/Plug-ins/Polycon');
    if (fs.existsSync(polyconPlugins)) {
        for (const name of fs.readdirSync(polyconPlugins).filter(n => !n.startsWith('.'))) {
            files.push({ path: `Scenarios/Polycon (moved)/Nova Files/${name}`,
                url: FILES + serve(path.join(polyconPlugins, name)) });
            // ...and loose in Plug-ins, as it used to sit: 12 plug-ins.
            files.push({ path: `Scenarios/Polycon (loose)/Plug-ins/${name}`,
                url: FILES + serve(path.join(polyconPlugins, name)) });
        }
    }
    const broken = path.join(OUT, 'broken Nova Data 1.rez');
    fs.writeFileSync(broken, Buffer.concat([Buffer.from('BRGR'), Buffer.alloc(60, 0xff)]));
    files.push({ path: 'Scenarios/Broken Scenario/Nova Files/Nova Data 1.rez', url: FILES + serve(broken) });
    const MAC_TC = 'Mac Conversion';
    const macFork = path.join(OUT, 'mac data fork');
    fs.writeFileSync(macFork, Buffer.alloc(0));
    // An app alone does not make a scenario: a .nplay marks it (no Plug-ins).
    files.push({ path: `Scenarios/${MAC_TC}/Play ${MAC_TC}.nplay`, url: FILES + serve(broken) });
    for (const name of ['Mac Data 1', 'Mac Graphics 1']) {
        files.push({ path: `Scenarios/${MAC_TC}/${MAC_TC}.app/Contents/Resources/Nova Files/${name}`,
            url: FILES + serve(macFork) });
    }
    console.log(`real library: ${files.length} files, ${(folderBytes(files) / 1e6).toFixed(1)} MB`
        + ` (${picks.join(', ')} + Polycon (moved) + Broken Scenario + ${MAC_TC})`);

    const browser = await launch('real');
    const page = await browser.newPage();
    watch(page, 'real');
    const scenarioInfo = () => page.evaluate(() => {
        const local = window.novaBoot?.local;
        return local && {
            scenario: local.scenarioId, fingerprint: local.fingerprint,
            files: local.mount.entries.length, unsupported: local.mount.unsupported.length,
            skipped: local.mount.skipped,
        };
    });
    const pick = async (id, { expectTitle = true } = {}) => {
        await page.waitForFunction(() => window.novaByoTest?.pickingScenario?.(),
            { timeout: 120000, polling: 100 });
        const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 5000 })
            .catch(() => undefined);
        await page.evaluate(s => window.novaByoTest.pickScenario(s), id);
        await navigation;
        if (expectTitle) {
            await clickPlayIfAsked(page, ['title']);
            await titleBuilt(page);
        }
    };

    // 1. Mount; the picker lists the real scenarios.
    await page.goto(`${BASE}/?mute=1&byoTestHook&choose`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 100 });
    await page.evaluate((f) => window.novaByoTest.provideFolder('evn_test', f), files);
    await page.waitForFunction(() => window.novaByoTest.pickingScenario(), { timeout: 120000, polling: 100 });
    const listed = await page.evaluate(() => [...document.querySelectorAll('#nova-byo-scenarios button[data-scenario]')]
        .map(b => b.innerText.replace(/\n/g, ' | ')));
    console.log('  picker:\n    ' + listed.join('\n    '));
    await page.screenshot({ path: path.join(OUT, 'real_picker.png') });
    const extra = fs.existsSync(polyconPlugins) ? 2 : 0;
    check(listed.length === picks.length + 3 + extra, 'real: every scenario listed (with "EV Nova")');

    // 2. EV Classic for Nova: the scenario with "EV Haikus.gif" in its Nova Files.
    await pick('EV Classic for Nova');
    const classic = await scenarioInfo();
    console.log(`  EV Classic for Nova: ${JSON.stringify(classic)}`);
    check(classic?.scenario === 'EV Classic for Nova'
        && classic.skipped.some(p => p.endsWith('EV Haikus.gif')),
        'real: EV Classic for Nova loads, "EV Haikus.gif" skipped as not game data');
    await page.screenshot({ path: path.join(OUT, 'real_ev_classic_title.png') });
    await page.keyboard.press('n');
    await wait(1500);
    await page.keyboard.press('Enter');
    const classicInSpace = await waitKind(page, ['inSpace'], 90000).then(() => true, () => false);
    await wait(3000);
    await page.screenshot({ path: path.join(OUT, 'real_ev_classic_after_new_pilot.png') });
    console.log(`  EV Classic for Nova: ${classicInSpace ? 'in space' : `did not reach space (${await kind(page)})`}`);

    // 3. A scenario that fails: back to the picker with the error, never a dead end.
    await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
    await pick('Broken Scenario', { expectTitle: false });
    await page.waitForFunction(() => window.novaByoTest?.scenarioError?.(), { timeout: 120000, polling: 200 });
    const brokenError = await page.evaluate(() => window.novaByoTest.scenarioError());
    console.log(`  broken: ${JSON.stringify(brokenError)}`);
    await page.screenshot({ path: path.join(OUT, 'real_broken_picker.png') });
    check(brokenError?.includes('"Broken Scenario" could not be loaded'),
        'real: a failing scenario returns to the picker with the error');
    const escapes = await page.evaluate(() => [...document.querySelectorAll('#nova-byo-scenarios button:not([data-scenario])')]
        .map(b => b.textContent));
    check(escapes.includes('Change folder…') && escapes.includes('Use the server\'s data'),
        'real: the picker offers "Change folder…" and "Use the server\'s data"');

    // 4. Reload with the broken scenario remembered: the picker again, no loop.
    await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.scenarioError?.(), { timeout: 120000, polling: 200 });
    check(true, 'real: a remembered failing scenario falls back to the picker on page load');
    await pick('EV Override for Nova');
    check((await scenarioInfo())?.scenario === 'EV Override for Nova',
        'real: recovered into another scenario from the picker');

    // 5. Polycon as it is on disk (an empty Nova Files beside its
    //    plug-ins): on the base Nova Files, and a new pilot flies.
    const intoSpace = async (id, shot, titleShot) => {
        const errorsBefore = errors.length;
        await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario&nointro`, { waitUntil: 'domcontentloaded' });
        await pick(id);
        const info = await scenarioInfo();
        if (titleShot) {
            await page.screenshot({ path: path.join(OUT, titleShot) });
        }
        await page.keyboard.press('n');
        await wait(1500);
        await page.keyboard.press('Enter');
        const inSpace = await waitKind(page, ['inSpace'], 120000).then(() => true, () => false);
        await wait(2000);
        // The mouse over space, so the shot shows the game cursor (spïn 650).
        await page.mouse.move(700, 250);
        await wait(1000);
        await page.screenshot({ path: path.join(OUT, shot) });
        console.log(`  ${id}: ${info?.files} files, ${inSpace ? 'in space' : `not in space (${await kind(page)})`}`);
        // This scenario's own console errors (missing art, sounds...).
        const own = [...new Set(errors.slice(errorsBefore)
            .filter(e => !e.includes('Failed to load resource')))];
        if (own.length > 0) {
            console.log(`  ${id} console errors: ${own.length} distinct\n    ${own.join('\n    ')}`);
        }
        return { info, inSpace };
    };
    if (picks.includes('Polycon')) {
        const polycon = await intoSpace('Polycon', 'real_polycon_space.png');
        const polyconFiles = await page.evaluate(() =>
            window.novaBoot.local.mount.entries.map(e => e.path));
        // Its 12 files, as they are on disk: ONE plug-in, Plug-ins/Polycon/.
        const onDisk = fs.readdirSync(polyconPlugins).filter(n => !n.startsWith('.'));
        const plugins = polyconFiles.filter(p => p.startsWith('Plug-ins/'));
        console.log(`  Polycon plug-in files: ${plugins.length} (${plugins.slice(0, 2).join(', ')}, ...)`);
        check(polycon.info?.scenario === 'Polycon' && onDisk.length === 12
            && plugins.length === onDisk.length
            && onDisk.every(n => plugins.includes(`Plug-ins/Polycon/${n}`))
            && polyconFiles.some(p => p.startsWith('Nova Files/Nova Graphics'))
            && polycon.inSpace,
        'real: Polycon (empty Nova Files) loads Plug-ins/Polycon/ as one plug-in on the base and flies');
    }
    // 6. Polycon's plug-ins moved into its Nova Files, as Matthew tried:
    //    no rlëD 700 (stars) and no stock art, but Enter Ship works.
    if (extra) {
        const moved = await intoSpace('Polycon (moved)', 'real_polycon_moved_space.png');
        check(moved.inSpace, 'real: a data set without the stars still enters space');
        // Its files loose in Plug-ins are 12 plug-ins, whose namespaces
        // split the ids they share: the load fails, and the picker says
        // to put them in one folder.
        await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
        await pick('Polycon (loose)', { expectTitle: false });
        await page.waitForFunction(() => window.novaByoTest?.scenarioError?.(), { timeout: 240000, polling: 200 });
        const looseError = await page.evaluate(() => window.novaByoTest.scenarioError());
        console.log(`  Polycon (loose): ${JSON.stringify(looseError)}`);
        await page.screenshot({ path: path.join(OUT, 'real_polycon_loose_picker.png') });
        check(looseError?.includes('is not defined by any data source')
            && looseError.includes('put them together in a folder inside Plug-ins'),
        'real: Polycon\'s files loose in Plug-ins fail to load with the one-folder advice');
    }
    // 7. Ashen Galaxy and Acheron: total conversions whose Nova Files is in
    //    their app bundle (.rez since 2026-12-02; the Mac originals beside
    //    it in "Nova Files-mac" are not copied). Found there, with their
    //    plug-ins (Acheron's Renegade Enhance), and a new pilot flies.
    const pickerDetail = id => page.waitForFunction(s => window.novaByoTest?.pickingScenario?.()
        && document.querySelector(`#nova-byo-scenarios button[data-scenario="${s}"]`)?.innerText,
    { timeout: 120000, polling: 100 }, id).then(h => h.jsonValue());
    const appTcs = [
        { id: 'Ashen Galaxy', core: 'Ashen Galaxy Data 1.rez', plugin: 'Full Screen Map.rez' },
        { id: 'Acheron', core: 'Acheron Universe.rez', plugin: 'Renegade Enhance.rez' },
    ].filter(tc => picks.includes(tc.id));
    for (const { id, core, plugin } of appTcs) {
        await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
        const detail = await pickerDetail(id);
        console.log(`  ${id}: ${String(detail).replace(/\n/g, ' | ')}`);
        const short = id.split(' ')[0].toLowerCase();
        const tc = await intoSpace(id, `real_${short}_space.png`, `real_${short}_title.png`);
        const loaded = await page.evaluate(() => {
            const report = window.novaBoot.local.host.loadResult?.report;
            return {
                read: report?.readFiles ?? [],
                // Data files left out (music and movies are not data).
                skipped: (report?.skippedFiles ?? []).filter(s => !s.notAPlugin)
                    .map(s => JSON.stringify(s)),
                ships: window.novaBoot.local.host.loadResult?.ships,
                systems: window.novaBoot.local.host.loadResult?.systems,
            };
        });
        console.log(`  ${id}: read ${loaded.read.length} files, ${loaded.ships} ships, `
            + `${loaded.systems} systems; data skipped: ${JSON.stringify(loaded.skipped)}`);
        check(String(detail).includes(`${id}.app`) && tc.info?.scenario === id
            && tc.info.unsupported === 0
            && loaded.read.some(p => p.endsWith(`Nova Files/${core}`))
            && !loaded.read.some(p => p.includes('Nova Graphics'))
            && loaded.read.some(p => p.endsWith(`Plug-ins/${plugin}`))
            && loaded.skipped.length === 0 && tc.inSpace,
        `real: ${id} (.rez Nova Files in its app, with "${plugin}") loads alone and flies`);
    }

    // 8. Mac resource-fork Nova Files in an app bundle: found, and a clear
    //    error at the picker (the rule Ashen Galaxy and Acheron needed).
    {
        await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
        const detail = await pickerDetail(MAC_TC);
        await pick(MAC_TC, { expectTitle: false });
        await page.waitForFunction(() => window.novaByoTest?.scenarioError?.(), { timeout: 120000, polling: 200 });
        const error = await page.evaluate(() => window.novaByoTest.scenarioError());
        console.log(`  ${MAC_TC}: ${JSON.stringify(error)}`);
        await page.screenshot({ path: path.join(OUT, 'real_mac_conversion_picker.png') });
        check(String(detail).includes(`${MAC_TC}.app`) && error?.includes('Mac resource-fork'),
            `real: ${MAC_TC}'s Nova Files found in its app; Mac files named at the picker`);
    }

    // 9. More real scenarios.
    const done = ['EV Classic for Nova', 'EV Override for Nova', 'Polycon',
        ...appTcs.map(tc => tc.id)];
    for (const id of picks.filter(p => !done.includes(p))) {
        await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
        await pick(id);
        const info = await scenarioInfo();
        console.log(`  ${id}: ${info?.files} files, ${info?.unsupported} Mac-fork, `
            + `${info?.skipped.length} not game data (${info?.skipped.slice(0, 4).join(', ')})`);
        check(info?.scenario === id, `real: ${id} loads to the title`);
    }
    await page.screenshot({ path: path.join(OUT, 'real_last_title.png') });

    // 10. The picker's "Use the server's data".
    await page.goto(`${BASE}/?mute=1&byoTestHook&chooseScenario`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.pickingScenario?.(), { timeout: 120000, polling: 100 });
    await page.evaluate(() => window.novaByoTest.escapePicker('serverData'));
    await titleBuilt(page);
    check(await page.evaluate(() => window.novaBoot?.local === undefined),
        'real: "Use the server\'s data" from the picker');
}

// ── big: a huge plug-in scenario, cold and warm load times ────────────
if (PHASES.includes('big')) {
    // BIG_SCENARIO (default "SuperNova Graphics": ~45 .rez plug-ins, 458 MB,
    // on the base Nova Files) from REAL_LIBRARY, read in place, as a
    // library of the base game and that one scenario. Times: scenario pick
    // -> title, and Enter Ship -> in space; cold (fresh profile), then two
    // warm reloads of the same profile.
    const LIBRARY = process.env.REAL_LIBRARY
        ?? path.join(os.homedir(), 'Projects/NovaJS/tmp/evn_test');
    const BIG = process.env.BIG_SCENARIO ?? 'SuperNova Graphics';
    const files = [];
    const walk = (abs, rel) => {
        for (const name of fs.readdirSync(abs)) {
            const full = path.join(abs, name);
            const stat = fs.lstatSync(full);
            if (name.startsWith('.') || stat.isSymbolicLink()
                || (stat.isDirectory() && name.endsWith('.app'))) {
                continue;
            }
            if (stat.isDirectory()) {
                walk(full, `${rel}/${name}`);
            } else {
                files.push({ path: `${rel}/${name}`, url: FILES + serve(full) });
            }
        }
    };
    walk(path.join(LIBRARY, 'Nova Files'), 'Nova Files');
    walk(path.join(LIBRARY, 'Scenarios', BIG), `Scenarios/${BIG}`);
    console.log(`big library: ${files.length} files, ${(folderBytes(files) / 1e6).toFixed(1)} MB`
        + ` (base Nova Files + ${BIG})`);

    const browser = await launch('big');
    const page = await browser.newPage();
    watch(page, 'big');
    const fingerprints = [];
    const enterShip = async (label, fresh) => {
        await titleBuilt(page);
        const start = Date.now();
        if (fresh) {
            // New Pilot, and its dialog's default button.
            await page.keyboard.press('n');
            await wait(800);
            await page.keyboard.press('Enter');
        } else {
            // The title's Enter Ship hotkey (the pilot from the cold load).
            await page.keyboard.press('e');
        }
        const reached = await waitKind(page, ['inSpace'], 240000).then(() => true, () => false);
        const ms = Date.now() - start;
        if (!reached) {
            await page.screenshot({ path: path.join(OUT, `big_${label}_stuck.png`) });
            check(false, `big ${label}: in space within 240 s (stuck in ${await kind(page)})`);
            return ms;
        }
        await wait(3000);
        await page.screenshot({ path: path.join(OUT, `big_${label}_in_space.png`) });
        check(await kind(page) === 'inSpace', `big ${label}: in space`);
        return ms;
    };
    const pickBig = async () => {
        await page.waitForFunction(() => window.novaByoTest?.pickingScenario?.(),
            { timeout: 120000, polling: 50 });
        // The first pick answers the mount's picker in place (no
        // navigation): the page's own clock times it.
        return page.evaluate(s => {
            const pickedAt = performance.now();
            window.novaByoTest.pickScenario(s);
            return pickedAt;
        }, BIG);
    };

    // Cold: copy into OPFS (not timed), pick, title, a new pilot into space.
    await page.goto(`${BASE}/?mute=1&byoTestHook&choose&chooseScenario&nointro`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 100 });
    const copyStart = Date.now();
    await page.evaluate((f) => window.novaByoTest.provideFolder('big', f), files);
    console.log(`  copied into OPFS in ${Date.now() - copyStart} ms`);
    const { result: coldTitle, peakMB, parseWorkerPeakMB } = await peakRss(browser, async () => {
        const pickedAt = await pickBig();
        // Polled in the page every frame: the page's own time of the title.
        const titleAt = await page.evaluate(() => new Promise(resolve => {
            const poll = () => (window.novaClientState?.().kind === 'title'
                ? resolve(performance.now()) : setTimeout(poll, 10));
            poll();
        }));
        return Math.round(titleAt - pickedAt);
    }, page);
    const coldBoot = await bootTimings(page);
    fingerprints.push(coldBoot?.local?.fingerprint);
    measure(`big cold: scenario pick to title`, { ms: coldTitle, peakMB, parseWorkerPeakMB, boot: coldBoot });
    await page.screenshot({ path: path.join(OUT, 'big_cold_title.png') });
    // BIG_PROFILE=1: a CPU profile of the parse worker during Enter Ship.
    const parseWorker = page.workers().find(w => w.url().includes('byo_data_worker'));
    if (process.env.BIG_PROFILE && parseWorker) {
        await parseWorker.client.send('Profiler.enable');
        await parseWorker.client.send('Profiler.start');
    }
    const coldEnter = await peakRss(browser, () => enterShip('cold', true), page);
    if (process.env.BIG_PROFILE && parseWorker) {
        const { profile } = await parseWorker.client.send('Profiler.stop');
        fs.writeFileSync(path.join(OUT, 'big_cold_enter_worker.cpuprofile'), JSON.stringify(profile));
    }
    measure('big cold: Enter Ship to in space', { ms: coldEnter.result, peakMB: coldEnter.peakMB, parseWorkerPeakMB: coldEnter.parseWorkerPeakMB });
    if (process.env.BYO_DEBUG) {
        // Fetches over 2 s, from the page and every worker's resource timing.
        const slow = () => performance.getEntriesByType('resource')
            .filter(e => e.duration > 2000)
            .map(e => `${Math.round(e.startTime)}+${Math.round(e.duration)} ms ${e.name.replace(/^https?:\/\/[^/]+/, '')}`);
        console.log('  slow page fetches: ' + JSON.stringify(await page.evaluate(slow)));
        for (const worker of page.workers()) {
            console.log(`  slow fetches of ${worker.url().replace(/^https?:\/\/[^/]+/, '')}: `
                + JSON.stringify(await worker.evaluate(slow).catch(e => String(e))));
        }
    }
    // Two fetches of one image nobody asked for yet, racing the service
    // worker's cache put: both reach the parse worker, which must not hand
    // out (transfer) its cached buffer.
    const twice = await page.evaluate(async () => {
        const ids = await (await fetch('/gameData/ids.json')).json();
        const id = ids.SpriteSheetImage[ids.SpriteSheetImage.length - 3];
        const url = `/gameData/SpriteSheetImage/${encodeURIComponent(id)}.png`;
        const answers = await Promise.all([fetch(url), fetch(url)]);
        return Promise.all(answers.map(async r => `${r.status} ${(await r.arrayBuffer()).byteLength}`));
    });
    console.log(`  one image fetched twice at once: ${twice.join(', ')}`);
    check(twice[0] === twice[1] && twice[0].startsWith('200 ') && twice[0] !== '200 0',
        'big: the same image asked for twice at once is served twice');

    // Warm: reload (same profile, same folder); title; Enter Ship with the pilot.
    for (const label of ['warm1', 'warm2']) {
        const { result: warmTitle, peakMB: wPeak, parseWorkerPeakMB: wWorker } = await peakRss(browser, async () => {
            await page.goto(`${BASE}/?mute=1&byoTestHook`, { waitUntil: 'domcontentloaded' });
            await clickPlayIfAsked(page, ['title']);
            await waitKind(page, ['title'], 600000);
            return Math.round(await page.evaluate(() => performance.now()));
        }, page);
        const boot = await bootTimings(page);
        fingerprints.push(boot?.local?.fingerprint);
        measure(`big ${label}: navigation to title`, { ms: warmTitle, peakMB: wPeak, parseWorkerPeakMB: wWorker, boot });
        check(boot?.local?.mount?.hashedFiles === 0, `big ${label}: no file read for the fingerprint`);
        const enter = await peakRss(browser, () => enterShip(label, false), page);
        measure(`big ${label}: Enter Ship to in space`, { ms: enter.result, peakMB: enter.peakMB, parseWorkerPeakMB: enter.parseWorkerPeakMB });
    }
    console.log(`  fingerprints: ${fingerprints.join(' ')}`);
    check(fingerprints.every(f => f?.length === 32 && f === fingerprints[0]),
        'big: the same fingerprint cold and warm');
}

for (const { browser, profile } of browsers) {
    await browser.close().catch(() => undefined);
    fs.rmSync(profile, { recursive: true, force: true });
}
fileServer.close();
for (const [tag, urls] of Object.entries(networkGameData)) {
    console.log(`  ${tag}: ${urls.length} game-data responses from the network `
        + `(expected only before a folder is mounted), e.g. ${urls.slice(0, 3).join(', ')}`);
}
console.log(`screenshots: ${OUT}`);
console.log(`console errors (${errors.length}):`);
for (const e of errors.slice(0, 40)) {
    console.log('  ' + e);
}
// All of them, by kind (ids and line numbers folded together).
const kinds = new Map();
for (const e of errors) {
    const key = e.split('\n')[0].replace(/nova:\d+/g, 'nova:N').replace(/:\d+:\d+/g, '').slice(0, 140);
    kinds.set(key, (kinds.get(key) ?? 0) + 1);
}
console.log('console errors by kind:');
for (const [key, count] of [...kinds].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(4)}  ${key}`);
}
if (failures.length > 0) {
    console.log(`FAILED: ${failures.length}`);
    process.exit(1);
}
console.log('ALL PASS');
