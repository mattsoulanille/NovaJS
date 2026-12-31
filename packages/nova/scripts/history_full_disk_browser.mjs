// A pilot's history on a really full disk, in a real browser (#515), on synthetic
// data only. `rewind`: a rewind that cannot be stored says so and changes nothing,
// from the history view and from Open Pilot. `damaged`: a damaged history is not
// lost by reading it, and its readable first part stays. The browser is killed on
// the full disk, so that what counts is what the disk had. The profile must be on a
// small file system of its own, which the script fills; no root needed:
//   P=$(mktemp -d); unshare -rm bash -c "mount -t tmpfs -o size=80m tmpfs $P && \
//     PROFILE=$P CHROME_PATH=... [ENGINE=rust] [OUT=<dir for screenshots>] node scripts/history_full_disk_browser.mjs rewind|damaged"
//   (from packages/nova, built; ENGINE=rust: a pilot that Rust has played, whose mark
//   of its own saves (client/rust_mark.ts) goes with the rewind or stays as it was)
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { writeSyntheticRoot } from '../dist/src/communication/synthetic_plugin_fixture.js';
import { encodePict, placeholderImage } from 'novaparse/synthetic/pict';
import { buildResourceFork } from 'resource_fork/write';
import { pilotTexts, rustMark, rustMarkFits, rustMarkKey } from '../dist/src/client/rust_mark.js';
import { readPilotSave, SAVE_KEY } from './lib/pilot_save.mjs';
const RUST = process.env.ENGINE === 'rust', QUERY = RUST ? '&engine=rust' : '', MARK = rustMarkKey(SAVE_KEY);
const CASE = process.argv[2], PROFILE = process.env.PROFILE, FILLER = path.join(PROFILE, 'filler');
const size = fs.statfsSync(PROFILE); if (size.blocks * size.bsize > 200e6) throw new Error('PROFILE must be on a small file system of its own: this fills it.');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'history-disk-'));
const OUT = process.env.OUT ?? path.join(TMP, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
const PORT = await new Promise(r => { const p = net.createServer().listen(0, () => { const { port } = p.address(); p.close(() => r(port)); }); });
const BASE = `http://localhost:${PORT}`, bad = [], HISTORY = `${SAVE_KEY}:history`;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} [${CASE}] ${what}`); if (!ok) bad.push(what); };
let browser, page, server;
const shot = name => page.screenshot({ path: path.join(OUT, `${CASE}_${name}.png`) });
const launch = async () => { browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, protocolTimeout: 60000,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--window-size=1200,900', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1200, height: 900 }, userDataDir: PROFILE });
    page = await browser.newPage(); page.on('pageerror', e => check(false, `page error: ${String(e).slice(0, 300)}`)); };
const title = async () => { await page.goto(`${BASE}/?mute=1&nointro=1${QUERY}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaTitle && window.novaPilotStore && window.novaClientState?.().kind === 'title', { timeout: 30000 }); await page.evaluate(() => window.novaTitle.buildPromise); await wait(1000); };
const click = async name => { const at = await page.evaluate(w => { const walk = c => { if (!c.worldVisible && c !== window.app.stage) return; if (c.name === w) return c; for (const k of c.children ?? []) { const f = walk(k); if (f) return f; } };
        const f = walk(window.app.stage); if (!f) return; const b = f.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, name);
    if (at) await page.mouse.click(at.x, at.y); return !!at; };
const dom = text => page.waitForFunction(t => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(t)); b?.click(); return !!b; }, { timeout: 15000, polling: 50 }, text).then(() => true, () => false);
const texts = () => page.evaluate(() => { const out = []; const walk = c => { if (!c.worldVisible && c !== window.app.stage) return; if (typeof c.text === 'string') out.push(c.text); for (const k of c.children ?? []) walk(k); }; walk(window.app.stage); return out.join(' ').replace(/\s+/g, ' '); });
const status = () => page.evaluate(() => document.querySelector('[data-testid=open-pilot-status]')?.textContent ?? '');
const stored = () => page.evaluate((s, h, m) => ({ save: window.novaPilotStore.getItem(s), history: window.novaPilotStore.getItem(h), aside: window.novaPilotStore.getItem(`${h}:quarantine`), mark: window.novaPilotStore.getItem(m), discovery: window.novaPilotStore.getItem(`${s}:discovery`) }), SAVE_KEY, HISTORY, MARK);
const fits = now => rustMarkFits(now.mark, pilotTexts(SAVE_KEY, { getItem: k => ({ [SAVE_KEY]: now.save, [HISTORY]: now.history, [`${SAVE_KEY}:discovery`]: now.discovery })[k] ?? null }));
const labels = text => { try { return JSON.parse(text).checkpoints.map(c => c.label); } catch { return null; } };
/** Fills the disk but for `left` bytes. */
const fill = (left = 0) => { const f = fs.openSync(FILLER, 'a'); let n = 1 << 20; while (n) { try { fs.writeSync(f, Buffer.alloc(n)); } catch { n >>= 1; } } fs.closeSync(f); fs.truncateSync(FILLER, fs.statSync(FILLER).size - left); };
/** The browser dies on the full disk; then there is room: what is on it? */
const killed = async () => { browser.process().kill('SIGKILL'); await wait(500); fs.rmSync(FILLER, { force: true }); await launch(); await title(); return stored(); };
/** The history view, `up` rows above the newest checkpoint; Rewind, twice. */
const rewind = async up => { await page.keyboard.press('o'); await wait(800); check(await dom('History'), 'the history view opens'); await wait(2000);
    for (let i = 0; i < up; i++) { await page.keyboard.press('ArrowUp'); await wait(100); }
    await shot('history'); await click('Button:Rewind'); await wait(300); const start = Date.now(); await click('Button:Rewind') || await click('Button:Confirm?');
    await page.waitForFunction(() => document.querySelector('[data-testid=open-pilot-status]')?.textContent, { timeout: 20000, polling: 20 });
    console.log(`the rewind took ${Date.now() - start} ms`); const said = await status();
    if (RUST) { await wait(300); check(fits(await stored()), 'the mark is of the pilot as it is now'); } return said; };
try {
    // The scenario has no title art, and the title screen will not open without its background.
    const root = writeSyntheticRoot(path.join(TMP, 'data'), false);
    fs.writeFileSync(path.join(root, 'Nova Files', 'Title.ndat'), new Uint8Array(buildResourceFork([{ type: 'PICT', id: 8000, name: 'Title', data: encodePict(placeholderImage(1024, 768, 0x101020, 0x303050)) }])));
    server = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), NOVA_DATA_PATH: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => { const f = c => { if (String(c).includes('listening at port')) resolve(); };
        server.stdout.on('data', f); server.stderr.on('data', f); server.once('exit', code => reject(new Error(`server exited ${code}`))); });
    await launch(); await page.goto(`${BASE}/?reset=1&mute=1&nointro=1&enter=1${QUERY}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace', { timeout: 30000 }); await wait(1000);
    if (RUST) { const label = await page.evaluate(() => document.getElementById('nova-engine-label')?.textContent); check(label === 'Rust engine', `"${label}" plays`); }
    const save = await readPilotSave(page); await title();
    // Departed Port (100 cr), Departed Moon (200 cr), and flown on since (300 cr); 2 MB that
    // does not compress, so that writing the history again needs room.
    const before = await page.evaluate(async (saveKey, historyKey, env, damaged) => {
        let pad = ''; for (let i = 0; i < 30; i++) pad += btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(49152))));
        env.data.credits = 100; const history = { version: 1, base: { ...env, data: { ...env.data, pad } }, checkpoints: [
            { id: '1', label: 'Departed Port', patch: [], kind: 'depart' },
            { id: '2', label: 'Departed Moon', patch: [{ op: 'replace', path: '/data/credits', value: 200 }], kind: 'depart' }], nextId: 3 };
        env.data.credits = 300; const text = JSON.stringify(history);
        const store = window.novaPilotStore; store.setItem(saveKey, JSON.stringify(env));
        store.setItem(historyKey, damaged ? text.slice(0, -20) : text); await store.flush();
        return { save: store.getItem(saveKey), history: store.getItem(historyKey) };
    }, SAVE_KEY, HISTORY, save, CASE === 'damaged');
    if (RUST) { // As if Rust had saved it so.
        const mark = rustMark({ ...before, discovery: (await stored()).discovery });
        await page.evaluate(async (k, m) => { window.novaPilotStore.setItem(k, m); await window.novaPilotStore.flush(); }, MARK, mark); before.mark = mark;
    }
    await title();
    const same = now => now.save === before.save && now.history === before.history && (!RUST || now.mark === before.mark);
    if (CASE === 'rewind') {
        fill(); const said = await rewind(1); console.log('status:', said); await shot('refused');
        check(/could not be stored, so nothing has been changed/.test(said), 'the history view says that the rewind could not be stored');
        check(same(await stored()), 'nothing has changed on the page');
        await dom('Open'); await wait(3000); const notice = await texts(); await shot('open_refused');
        check(/is opened as it stands/.test(notice), 'Open Pilot says that the pilot could not be put back at its last departure');
        await click('Button:Okay'); await wait(500); check(await page.evaluate(() => window.novaClientState().kind === 'title' && !window.novaClientState().dialog), 'and the title is back');
        check(same(await stored()), 'nothing has changed on the page');
        check(same(await killed()), 'nor on the disk, the browser killed');
        console.log('status:', await rewind(1)); const now = await killed();
        check(JSON.parse(now.save).data.credits === 100 && JSON.stringify(labels(now.history)) === JSON.stringify(['Departed Port', 'Before rewind', 'Rewound to: Departed Port']), 'with room the rewind is on the disk as soon as it says so');
    } else {
        fill(600000); // Room for a delete, not for a copy.
        await page.keyboard.press('o'); await wait(3000); await shot('listed');
        check(same(await stored()), 'reading the damaged history changes nothing on the page');
        check(same(await killed()), 'nor on the disk, the browser killed');
        console.log('status:', await rewind(1)); const now = await killed(); console.log('history:', JSON.stringify(labels(now.history)));
        check(JSON.stringify(labels(now.history)) === JSON.stringify(['Departed Port', 'Before rewind', 'Rewound to: Departed Port']) && JSON.parse(now.save).data.credits === 100, 'its readable first part can be rewound to');
        check(now.aside === before.history, 'and its text is set aside whole');
    }
} catch (e) { bad.push('run'); console.log('ERROR run:', e?.stack ?? e); if (page) await shot('failure').catch(() => { }); }
finally { await browser?.close().catch(() => { }); server?.kill(); if (process.env.OUT) fs.rmSync(TMP, { recursive: true, force: true }); }
console.log('screenshots in', OUT);
process.exit(bad.length ? 1 : 0);
